import { Equals, Matches, IsString, IsUUID, MaxLength } from 'class-validator';

// The only registered client is Ponte Windows, using an ephemeral loopback port.
export class DesktopRedirectDto {
  @Matches(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/oauth\/callback$/)
  redirect_uri!: string;
}
export class DesktopConsentDto extends DesktopRedirectDto {
  @Matches(/^[A-Za-z0-9_-]{43}$/) code_challenge!: string;
}
export class DesktopExchangeDto extends DesktopRedirectDto {
  @Equals('authorization_code') grant_type!: string;
  @Equals('ponte-windows') client_id!: string;
  @Matches(/^[a-f0-9]{64}$/) code!: string;
  @Matches(/^[A-Za-z0-9_-]{43,128}$/) code_verifier!: string;
}

export class PublishTranslationDto {
  @IsUUID('4') sessionId!: string;
  @IsString() @MaxLength(512) audienceUrl!: string;
}
export class TranslationSessionDto {
  @IsUUID('4') sessionId!: string;
}
