export type TodoStatus = 'open' | 'done';
export type ActorKind = 'manual' | 'ai';
export type UnreadEvent = 'none' | 'ai_created' | 'ai_completed';

export interface Todo {
  id: string;
  title: string;
  project: string | null;
  note: string | null;
  pinned: boolean;
  status: TodoStatus;
  createdBy: ActorKind;
  createdSource: string | null;
  completedBy: ActorKind | null;
  completedReason: string | null;
  completedSource: string | null;
  unreadEvent: UnreadEvent;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ProjectCount {
  project: string;
  openCount: number;
}

export interface TodoSnapshot {
  open: Todo[];
  todayDone: Todo[];
  history: Todo[];
  projects: ProjectCount[];
  unreadCount: number;
}

export interface AppSettings {
  hotkey: string;
  theme: 'system' | 'light' | 'dark' | string;
  muted: boolean;
  taskbarStripEnabled: boolean;
  taskbarStripWidth: number;
  autoStart: boolean;
  autoCheckUpdates: boolean;
  onboardingCompleted: boolean;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  noReleaseYet: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  assetName: string | null;
  downloadUrl: string | null;
  assetSize: number | null;
  publishedAt: string | null;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
  stage: string;
}

export interface IpcEvent {
  type: string;
  todoIds: string[];
  summary: string;
  reason: string | null;
  project: string | null;
  source: string | null;
  count: number;
}

export type IntegrationStatus =
  | 'connected'
  | 'pending'
  | 'manual'
  | 'update_needed'
  | 'not_installed'
  | 'error';

export type ClientCategory = 'desktop' | 'cli' | 'ide' | 'extension' | 'orchestrator';

export interface ClientProduct {
  name: string;
  category: ClientCategory;
  detected: boolean;
}

export interface DetectedClient {
  id: string;
  name: string;
  iconKey: string;
  products: ClientProduct[];
  version: string | null;
  installed: boolean;
  connected: boolean;
  status: IntegrationStatus;
  statusDetail: string | null;
  mcpSnippet: string | null;
  configPath: string | null;
  configPaths: string[];
  skillPath: string | null;
  skillPaths: string[];
  tooltip: string;
}

export interface ClientOperationResult {
  clientId: string;
  ok: boolean;
  message: string;
  backupPaths: string[];
}

export interface DataInfo {
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  mcpExePath: string;
  appVersion: string;
}

export interface FocusPayload {
  id: string;
  isDone: boolean;
}
