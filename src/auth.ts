import { invoke, isTauri } from "@tauri-apps/api/core";

/** 云端账号用户信息（Rust `ApiUser` 的镜像） */
export interface CloudUser {
  id: string;
  email: string;
  name: string;
  avatarColor: string | null;
}

/** Rust `auth_status` 返回值：本地登录态 + 服务端校验结果 */
export interface CloudAuthStatus {
  authenticated: boolean;
  user: CloudUser | null;
  expiresAt: string | null;
  serverUrl: string;
  /** 本地有登录态但本次未能向服务端确认（离线 / 服务不可达） */
  offline: boolean;
  error: string | null;
}

/** Rust `auth_start_login` 返回值：设备授权申请结果 */
export interface DeviceLoginStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
  serverUrl: string;
}

/** Rust `auth_poll_login` 返回值（按 status 区分） */
export type DeviceLoginPoll =
  | { status: "pending" }
  | { status: "slow_down"; interval: number }
  | { status: "approved"; user: CloudUser; expiresAt: string }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "invalid" }
  | { status: "error"; message: string };

export function supportsCloudAuth(): boolean {
  return isTauri();
}

export function authStatus(): Promise<CloudAuthStatus> {
  return invoke<CloudAuthStatus>("auth_status");
}

export function authStartLogin(): Promise<DeviceLoginStart> {
  return invoke<DeviceLoginStart>("auth_start_login");
}

export function authPollLogin(deviceCode: string): Promise<DeviceLoginPoll> {
  return invoke<DeviceLoginPoll>("auth_poll_login", { deviceCode });
}

export function authLogout(): Promise<void> {
  return invoke<void>("auth_logout");
}
