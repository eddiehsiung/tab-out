// Shared types for chrome.storage.local data

export interface TabEntry {
  url: string;
  title: string;
  addedAt?: string;
  tabId?: number;
}

export interface LocalGroup {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
  description?: string;
  folderId?: string;
  tabs: TabEntry[];
}

export interface Folder {
  id: string;
  name: string;
  collapsed: boolean;
}

export interface DeferredItem {
  id: string;
  url: string;
  title: string;
  savedAt: string;
  completed: boolean;
  dismissed: boolean;
  completedAt?: string;
}

export interface StorageSchema {
  localGroups: LocalGroup[];
  localGroupsOrder: string[];
  folders: Folder[];
  foldersOrder: string[];
  deferred: DeferredItem[];
  tabOutViewMode: 'domains' | 'groups';
  expandedGroupIds: string[];  // panel: group IDs the user has manually expanded
}

export async function getStorage<K extends keyof StorageSchema>(
  keys: K | K[]
): Promise<Pick<StorageSchema, K>> {
  return chrome.storage.local.get(keys) as Promise<Pick<StorageSchema, K>>;
}

export async function setStorage(items: Partial<StorageSchema>): Promise<void> {
  return chrome.storage.local.set(items);
}
