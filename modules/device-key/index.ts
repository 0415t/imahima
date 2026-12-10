import { requireOptionalNativeModule } from 'expo';

type Purpose = 'enroll' | 'register' | 'fence' | 'lookup' | 'confirm_auth_revocation' | 'begin_logout'
  | 'lookup_generation' | 'begin_session_logout';
type Context = { issuer: string; userId: string; sessionId: string; nonce: string };
type Generational = { generation: string; operationId: string };
export type DeviceProofRequest = Context & (
  | { action: 'enroll-installation' }
  | { action: 'challenge'; purpose: Purpose; keyVersion: string }
  | { action: 'enroll' | 'lookup_generation'; keyVersion: string }
  | { action: 'begin_session_logout'; keyVersion: string; operationId: string }
  | (Generational & { action: 'fence' | 'lookup' | 'confirm_auth_revocation' | 'begin_logout'; keyVersion: string })
  | (Generational & {
      action: 'register'; keyVersion: string; token: string; platform: 'ios' | 'android'; deviceName?: string;
    })
);

type RecoveryContext = { issuer: string; keyVersion: string; nonce: string };
type RecoveryTarget = 'confirm' | 'ack';
type RecoveryBinding = { bindingUserId: string; bindingSessionId: string } & (
  { bindingGeneration: string; bindingOperationId?: never } | { bindingOperationId: string; bindingGeneration?: never });
export type LogoutRecoveryProofRequest = RecoveryContext & (
  | { action: 'challenge'; purpose: 'discover'; issuedAt: string; recoveryId?: never }
  | { action: 'challenge'; purpose: RecoveryTarget; issuedAt: string; recoveryId: string }
  | { action: 'discover'; purpose?: never; issuedAt?: never; recoveryId?: never }
  | (RecoveryBinding & ({ action: 'challenge'; purpose: 'discover-binding'; issuedAt: string }
    | { action: 'discover-binding' }))
  | { action: RecoveryTarget; purpose?: never; issuedAt?: never; recoveryId: string }
);

type Failure = {
  status: 'unsupported' | 'unavailable' | 'uninitialized' | 'initializing' | 'key-loss' | 'corrupt' | 'invalid-request';
  reason?: string;
};
export type DeviceIdentityResult = Failure | {
  status: 'ready'; installationId: string; publicKey: string;
  protection: 'secure-enclave' | 'tee' | 'strongbox' | 'secure-hardware';
};
export type DeviceSignatureResult = Failure | { status: 'ready'; signature: string };

type NativeDeviceKey = {
  getIdentity(): Promise<DeviceIdentityResult>;
  createInstallation(): Promise<DeviceIdentityResult>;
  signDeviceProof(request: DeviceProofRequest): Promise<DeviceSignatureResult>;
  signLogoutRecoveryProof?(request: LogoutRecoveryProofRequest): Promise<DeviceSignatureResult>;
  diagnoseIdentity?(): Promise<unknown>;
};

const native = requireOptionalNativeModule<NativeDeviceKey>('ImahimaDeviceKey');
const unsupported = { status: 'unsupported' } as const;

export async function getIdentity(): Promise<DeviceIdentityResult> {
  return native ? native.getIdentity() : unsupported;
}

export async function createInstallation(): Promise<DeviceIdentityResult> {
  return native ? native.createInstallation() : unsupported;
}

export async function signDeviceProof(request: DeviceProofRequest): Promise<DeviceSignatureResult> {
  return native ? native.signDeviceProof(request) : unsupported;
}

export async function signLogoutRecoveryProof(request: LogoutRecoveryProofRequest): Promise<DeviceSignatureResult> {
  return native?.signLogoutRecoveryProof?.(request) ?? unsupported;
}

export async function diagnoseIdentity(): Promise<unknown> {
  return native?.diagnoseIdentity ? native.diagnoseIdentity() : null;
}

export function supportsLogoutRecoverySigning(): boolean {
  return typeof native?.signLogoutRecoveryProof === 'function';
}
