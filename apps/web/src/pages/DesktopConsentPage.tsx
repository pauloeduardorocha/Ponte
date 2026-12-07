import { t, useLocale } from '../i18n';
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Stack,
  Typography,
} from '@mui/material';
import { apiRequest } from '../lib/api';
import { errorMessage } from '../lib/errors';

export function DesktopConsentPage() {
  useLocale();
  const params = new URLSearchParams(window.location.search);
  const redirect = params.get('redirect_uri') ?? '';
  const challenge = params.get('code_challenge') ?? '';
  const state = params.get('state') ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid =
    params.get('client_id') === 'ponte-windows' &&
    params.get('response_type') === 'code' &&
    params.get('code_challenge_method') === 'S256' &&
    /^[A-Za-z0-9_-]{43}$/.test(challenge) &&
    /^[A-Za-z0-9_-]{43}$/.test(state) &&
    /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/oauth\/callback$/.test(redirect) &&
    Number(redirect.split(':')[2]?.split('/')[0]) <= 65535;
  function finish(result: Record<string, string>) {
    const callback = new URL(redirect);
    callback.search = new URLSearchParams({ ...result, state }).toString();
    window.location.replace(callback.href);
  }
  async function approve() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const { code } = await apiRequest<{ code: string }>(
        '/live-translation/oauth/consent',
        {
          method: 'POST',
          body: { redirect_uri: redirect, code_challenge: challenge },
        },
      );
      finish({ code });
    } catch (reason) {
      setError(errorMessage(reason));
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardContent>
        <Stack spacing={2}>
          <Typography variant="h5">
            {t('Autorizar este computador para tradução')}
          </Typography>
          {valid ? (
            <>
              <Typography>
                {t(
                  'Confirme se você abriu o aplicativo Ponte neste computador. Ele poderá traduzir áudio e publicar a transmissão da igreja. Ao concluir, a autorização do computador anterior será revogada.',
                )}
              </Typography>
              <Button
                variant="contained"
                disabled={busy}
                onClick={() => void approve()}
              >
                {t('Autorizar computador')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => finish({ error: 'access_denied' })}
              >
                {t('Cancelar')}
              </Button>
            </>
          ) : (
            <Alert severity="error">
              {t(
                'Pedido inválido. Abra o aplicativo Windows e selecione Sign in.',
              )}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </CardContent>
    </Card>
  );
}
