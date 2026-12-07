import { createHash } from 'node:crypto';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import {
  LiveTranslationService,
  localAudienceUrl,
} from './live-translation.service';

describe('Live translation discovery and publication', () => {
  const token = 'a'.repeat(64),
    hash = createHash('sha256').update(token).digest('hex');
  const dto = {
    sessionId: '11111111-1111-4111-8111-111111111111',
    audienceUrl: `http://192.168.1.20:3210/listen/${'a'.repeat(24)}`,
  };
  const db = {
    liveTranslation: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const service = new LiveTranslationService(db as unknown as PrismaService);
  beforeEach(() => {
    jest.resetAllMocks();
  });
  it('rejects external URLs, credentials and control page URLs', () => {
    for (const url of [
      'https://evil.test/listen/' + 'a'.repeat(24),
      'http://127.0.0.1:3210/listen/' + 'a'.repeat(24),
      'http://192.168.1.2:3210/presenter#secret',
      dto.audienceUrl + '?token=secret',
      dto.audienceUrl.replace('192.168.1.20', 'user:pass@192.168.1.20'),
    ])
      expect(() => localAudienceUrl(url)).toThrow();
    expect(localAudienceUrl(dto.audienceUrl)).toBe(dto.audienceUrl);
  });
  it('stores only the credential hash and revokes an existing publication', async () => {
    const result = await service.rotateCredential();
    expect(result.token).toMatch(/^[a-f0-9]{64}$/);
    const write = db.liveTranslation.upsert.mock.calls[0]![0];
    expect(JSON.stringify(write)).not.toContain(result.token);
    expect(write.update).toMatchObject({
      audienceUrl: null,
      expiresAt: null,
      sessionId: null,
    });
  });
  it('returns no URL for an expired publication or secret fields for a live one', async () => {
    db.liveTranslation.findUnique.mockResolvedValue({
      audienceUrl: dto.audienceUrl,
      expiresAt: new Date(Date.now() - 1),
      deviceTokenHash: hash,
    });
    expect(await service.status()).toEqual({
      active: false,
      audienceUrl: null,
      expiresAt: null,
    });
    db.liveTranslation.findUnique.mockResolvedValue({
      audienceUrl: dto.audienceUrl,
      expiresAt: new Date(Date.now() + 120000),
      deviceTokenHash: hash,
    });
    expect(await service.status()).toMatchObject({
      active: true,
      audienceUrl: dto.audienceUrl,
    });
    expect(await service.status()).not.toHaveProperty('deviceTokenHash');
  });
  it('requires a valid device token and atomically scopes publication to its lease', async () => {
    await expect(service.publish(dto)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    db.liveTranslation.findUnique.mockResolvedValue({ deviceTokenHash: hash });
    await expect(
      service.publish(dto, 'Bearer ' + 'b'.repeat(64)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    db.liveTranslation.updateMany.mockResolvedValue({ count: 1 });
    expect(await service.publish(dto, 'Bearer ' + token)).toMatchObject({
      active: true,
      audienceUrl: dto.audienceUrl,
    });
    expect(db.liveTranslation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          deviceTokenHash: hash,
          OR: expect.arrayContaining([{ sessionId: dto.sessionId }]),
        }),
      }),
    );
    db.liveTranslation.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.publish(dto, 'Bearer ' + token),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('binds a one-time grant to the verifier, callback and expiration', async () => {
    const verifier = 'x'.repeat(43),
      challenge = createHash('sha256').update(verifier).digest('base64url');
    const redirect_uri = 'http://127.0.0.1:49152/oauth/callback';
    const { code } = await service.consent({
      code_challenge: challenge,
      redirect_uri,
    });
    const grantHash = createHash('sha256').update(code).digest('hex');
    expect(db.liveTranslation.upsert.mock.calls[0]![0].update).toMatchObject({
      grantHash,
      grantChallenge: challenge,
      grantRedirect: redirect_uri,
    });
    const dto = {
      code,
      code_verifier: verifier,
      redirect_uri,
      grant_type: 'authorization_code',
      client_id: 'ponte-windows',
    };
    db.liveTranslation.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    expect(await service.exchange(dto)).toMatchObject({
      scope: 'translation',
      token_type: 'Bearer',
    });
    expect(db.liveTranslation.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'church',
        grantHash,
        grantChallenge: challenge,
        grantRedirect: redirect_uri,
        grantExpires: { gt: expect.any(Date) },
      },
      data: expect.objectContaining({ grantHash: null, oauthDevice: true }),
    });
    await expect(service.exchange(dto)).rejects.toMatchObject({
      response: { error: 'invalid_grant' },
    });
  });
  it('only provisions short-lived Gemini sessions for authorized OAuth devices', async () => {
    db.liveTranslation.findUnique.mockResolvedValue({ deviceTokenHash: hash });
    const request = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(Response.json({ name: 'auth_tokens/test' }));
    try {
      db.liveTranslation.count.mockResolvedValueOnce(0).mockResolvedValue(1);
      await expect(
        service.sessionToken('Bearer ' + token, 'secret'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(request).not.toHaveBeenCalled();
      expect(await service.sessionToken('Bearer ' + token, 'secret')).toEqual({
        token: 'auth_tokens/test',
      });
      const options = request.mock.calls[0]![1]!;
      expect(JSON.parse(String(options.body))).toMatchObject({
        uses: 1,
        fieldMask: 'model',
      });
      expect(options.body).not.toContain('secret');
    } finally {
      request.mockRestore();
    }
  });
  it('revocation cancels the device, outstanding grants and publication together', async () => {
    await service.revoke();
    expect(db.liveTranslation.updateMany).toHaveBeenCalledWith({
      where: { id: 'church' },
      data: expect.objectContaining({
        oauthDevice: false,
        grantHash: null,
        grantExpires: null,
        sessionId: null,
        expiresAt: null,
        audienceUrl: null,
      }),
    });
  });
  it('only unpublishes the matching device session', async () => {
    db.liveTranslation.findUnique.mockResolvedValue({ deviceTokenHash: hash });
    await service.unpublish(dto.sessionId, 'Bearer ' + token);
    expect(db.liveTranslation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'church',
          deviceTokenHash: hash,
          sessionId: dto.sessionId,
        },
      }),
    );
  });
});
