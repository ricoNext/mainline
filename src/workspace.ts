import { invoke, isTauri } from "@tauri-apps/api/core";

/** 本机个人空间：未登录时的项目、以及升级前的旧项目都归它 */
export const LOCAL_WORKSPACE_ID = "local-personal";

/** 与 OpenDesign `packages/contracts/src/api/collab.ts` 对齐的工作空间契约 */
export type WorkspaceType = "personal" | "team";
export type CollabMemberRole = "owner" | "admin" | "member";
export type WorkspaceMemberStatus = "active" | "removed";
export type WorkspaceLifecycleState =
  | "active"
  | "billing_past_due"
  | "locked"
  | "deleting"
  | "deleted";
export type WorkspaceBillingState =
  | "free"
  | "active"
  | "past_due"
  | "canceled"
  | "inactive"
  | "locked";
export type WorkspaceProviderMode = "platform_credits" | "personal_byok";

export interface WorkspacePermissions {
  canManageMembers: boolean;
  canManageBilling: boolean;
  canInviteMembers: boolean;
  canManageAutoRecharge: boolean;
  canShareProjects: boolean;
  canWriteSyncedFiles: boolean;
  canViewWorkspaceSettings: boolean;
  canManageSharedResources: boolean;
}

export const NO_WORKSPACE_PERMISSIONS: WorkspacePermissions = {
  canManageMembers: false,
  canManageBilling: false,
  canInviteMembers: false,
  canManageAutoRecharge: false,
  canShareProjects: false,
  canWriteSyncedFiles: false,
  canViewWorkspaceSettings: false,
  canManageSharedResources: false,
};

export interface WorkspaceSeatSummary {
  seatLimit: number;
  usedSeats: number;
  availableSeats: number;
  isSeatFull: boolean;
}

export interface WorkspaceDirectoryItem {
  workspaceId: string;
  workspaceName: string;
  workspaceType: WorkspaceType;
  workspaceMemberId: string;
  role: CollabMemberRole;
  memberStatus: WorkspaceMemberStatus;
  lifecycleState: WorkspaceLifecycleState;
  memberCount?: number;
  isDefault?: boolean;
}

export interface WorkspaceCollabContext {
  workspaceId: string;
  workspaceType: WorkspaceType;
  workspaceMemberId: string;
  memberCount?: number;
  role: CollabMemberRole;
  memberStatus: WorkspaceMemberStatus;
  lifecycleState: WorkspaceLifecycleState;
  billingState: WorkspaceBillingState;
  planId: string | null;
  providerMode: WorkspaceProviderMode;
  seatSummary: WorkspaceSeatSummary;
  permissions: WorkspacePermissions;
  teamId?: string;
  teamName?: string;
  workspaceName?: string;
  displayName?: string;
  avatarUrl?: string | null;
}

/** Rust `workspace_directory` 返回值 */
export interface WorkspaceDirectoryResponse {
  items: WorkspaceDirectoryItem[];
  activeWorkspaceId: string;
  /** 目录来自本地缓存（网络不可用 / 服务异常） */
  offline?: boolean;
  error?: string;
}

/** Rust `workspace_context` 返回值 */
export interface WorkspaceContextResponse {
  context: WorkspaceCollabContext;
  /** 上下文来自本地缓存 */
  offline?: boolean;
}

export function supportsWorkspaces(): boolean {
  return isTauri();
}

export function workspaceDirectory(): Promise<WorkspaceDirectoryResponse> {
  return invoke<WorkspaceDirectoryResponse>("workspace_directory");
}

export function workspaceContext(workspaceId: string): Promise<WorkspaceContextResponse> {
  return invoke<WorkspaceContextResponse>("workspace_context", { workspaceId });
}

export function workspaceSetActive(workspaceId: string): Promise<string> {
  return invoke<string>("workspace_set_active", { workspaceId });
}
