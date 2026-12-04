import * as OTPAuth from 'otpauth';
import QRCode from 'qrcode';

export interface TotpSetupPayload {
  secretBase32: string;
  otpauthUri: string;
  qrDataUrl: string;
  recoveryCodes: string[];
}

export async function generateTotpSetup(adminEmail: string): Promise<TotpSetupPayload> {
  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: 'TTBD-G AI',
    label: adminEmail,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret,
  });

  const otpauthUri = totp.toString();
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
    width: 220,
    margin: 2,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });

  const recoveryCodes = Array.from({ length: 5 }, () => {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
      .join('');
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
  });

  return {
    secretBase32: secret.base32,
    otpauthUri,
    qrDataUrl,
    recoveryCodes,
  };
}

export function verifyTotpToken(secretBase32: string, token: string): boolean {
  const cleaned = token.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) return false;

  const totp = new OTPAuth.TOTP({
    issuer: 'TTBD-G AI',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });

  const delta = totp.validate({ token: cleaned, window: 1 });
  return delta !== null;
}
