import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import {
  DesktopConsentDto,
  DesktopExchangeDto,
  PublishTranslationDto,
} from './live-translation.dto';

const id = 'church';
export function localAudienceUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('Endereço local inválido');
  }
  const octets = url.hostname.split('.').map(Number);
  const second = octets[1] ?? -1;
  const local =
    octets.length === 4 &&
    octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (octets[0] === 10 ||
      (octets[0] === 192 && second === 168) ||
      (octets[0] === 172 && second >= 16 && second <= 31));
  if (
    !local ||
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/listen\/[a-f0-9]{24}$/.test(url.pathname)
  )
    throw new BadRequestException(
      'Use o link da audiência na rede Wi-Fi da igreja',
    );
  return url.href;
}
@Injectable()
export class LiveTranslationService {
  constructor(private readonly db: PrismaService) {}
  async status() {
    const row = await this.db.liveTranslation.findUnique({
      where: { id },
      select: { audienceUrl: true, expiresAt: true },
    });
    return row?.audienceUrl &&
      row.expiresAt &&
      row.expiresAt.getTime() > Date.now()
      ? {
          active: true,
          audienceUrl: row.audienceUrl,
          expiresAt: row.expiresAt.toISOString(),
        }
      : { active: false, audienceUrl: null, expiresAt: null };
  }
  private readonly clearGrant = {
    grantHash: null,
    grantRedirect: null,
    grantChallenge: null,
    grantExpires: null,
  };
  async consent(dto: DesktopConsentDto) {
    const code = randomBytes(32).toString('hex');
    const grant = {
      grantHash: this.hash(code),
      grantRedirect: dto.redirect_uri,
      grantChallenge: dto.code_challenge,
      grantExpires: new Date(Date.now() + 120000),
    };
    await this.db.liveTranslation.upsert({
      where: { id },
      update: grant,
      create: {
        id,
        deviceTokenHash: this.hash(randomBytes(32).toString('hex')),
        ...grant,
      },
    });
    return { code };
  }
  async exchange(dto: DesktopExchangeDto) {
    const token = randomBytes(32).toString('hex');
    const result = await this.db.liveTranslation.updateMany({
      where: {
        id,
        grantHash: this.hash(dto.code),
        grantChallenge: createHash('sha256')
          .update(dto.code_verifier)
          .digest('base64url'),
        grantRedirect: dto.redirect_uri,
        grantExpires: { gt: new Date() },
      },
      data: {
        ...this.clearGrant,
        deviceTokenHash: this.hash(token),
        oauthDevice: true,
        sessionId: null,
        expiresAt: null,
        audienceUrl: null,
      },
    });
    if (!result.count)
      throw new BadRequestException({ error: 'invalid_grant' });
    return { access_token: token, token_type: 'Bearer', scope: 'translation' };
  }
  async revoke() {
    await this.db.liveTranslation.updateMany({
      where: { id },
      data: {
        ...this.clearGrant,
        deviceTokenHash: this.hash(randomBytes(32).toString('hex')),
        oauthDevice: false,
        sessionId: null,
        expiresAt: null,
        audienceUrl: null,
      },
    });
  }
  async rotateCredential() {
    const token = randomBytes(32).toString('hex');
    const data = {
      deviceTokenHash: this.hash(token),
      ...this.clearGrant,
      oauthDevice: false,
      sessionId: null,
      audienceUrl: null,
      expiresAt: null,
    };
    await this.db.liveTranslation.upsert({
      where: { id },
      create: { id, ...data },
      update: data,
    });
    return { token };
  }
  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
  private async authorize(authorization?: string) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException();
    const hash = this.hash(token);
    const row = await this.db.liveTranslation.findUnique({
      where: { id },
      select: { deviceTokenHash: true },
    });
    if (!row || row.deviceTokenHash !== hash) throw new UnauthorizedException();
    return hash;
  }
  async sessionToken(authorization?: string, key?: string) {
    const hash = await this.authorize(authorization);
    if (
      !(await this.db.liveTranslation.count({
        where: { id, deviceTokenHash: hash, oauthDevice: true },
      }))
    )
      throw new UnauthorizedException();
    if (!key?.trim())
      throw new ServiceUnavailableException('Configure a chave Gemini na API.');
    const now = Date.now();
    try {
      const response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/auth_tokens',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': key.trim(),
          },
          body: JSON.stringify({
            uses: 1,
            newSessionExpireTime: new Date(now + 60000),
            expireTime: new Date(now + 1800000),
            fieldMask: 'model',
            bidiGenerateContentSetup: {
              model: 'models/gemini-3.5-live-translate-preview',
            },
          }),
        },
      );
      if (response.ok) {
        const { name } = await response.json();
        if (typeof name === 'string' && name.startsWith('auth_tokens/'))
          return { token: name };
      }
    } catch {
      /* Never forward Google's payload or credentials to clients. */
    }
    throw new ServiceUnavailableException(
      'Gemini indisponível para iniciar o canal.',
    );
  }
  async publish(dto: PublishTranslationDto, authorization?: string) {
    const hash = await this.authorize(authorization),
      audienceUrl = localAudienceUrl(dto.audienceUrl);
    const expiresAt = new Date(Date.now() + 120000);
    const result = await this.db.liveTranslation.updateMany({
      where: {
        id,
        deviceTokenHash: hash,
        OR: [
          { sessionId: dto.sessionId },
          { expiresAt: null },
          { expiresAt: { lte: new Date() } },
        ],
      },
      data: { sessionId: dto.sessionId, audienceUrl, expiresAt },
    });
    if (!result.count)
      throw new ConflictException(
        'Outra transmissão está publicada. Aguarde ou revogue a credencial na administração.',
      );
    return { active: true, audienceUrl, expiresAt: expiresAt.toISOString() };
  }
  async unpublish(sessionId: string, authorization?: string) {
    const hash = await this.authorize(authorization);
    await this.db.liveTranslation.updateMany({
      where: { id, deviceTokenHash: hash, sessionId },
      data: { sessionId: null, audienceUrl: null, expiresAt: null },
    });
    return { active: false };
  }
}
