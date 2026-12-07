ALTER TABLE "live_translation" DROP COLUMN "keyClaimAvailable",
  ADD COLUMN "oauthDevice" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "grantHash" VARCHAR(64),
  ADD COLUMN "grantChallenge" VARCHAR(43),
  ADD COLUMN "grantRedirect" VARCHAR(128),
  ADD COLUMN "grantExpires" TIMESTAMPTZ(6);
