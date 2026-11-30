import type { FormEvent, ReactNode, RefObject } from 'react';

export interface KnowledgeBaseItem {
  id: string;
  name: string;
  description: string;
  status: 'ACTIVE' | 'DISABLED';
}

export interface KnowledgeDocumentItem {
  id: string;
  title: string;
  sourceType: 'TEXT' | 'TXT' | 'JSON' | 'PDF' | 'IMAGE' | 'DOCX' | 'PPTX' | 'MARKDOWN' | 'HTML' | 'MD' | 'XLSX' | 'CSV' | 'PNG' | 'JPG' | 'JPEG' | 'WEBP';
  status: 'PROCESSING' | 'READY' | 'FAILED';
  stage: string;
  chunkCount: number;
  error: { message: string } | null;
  originalFileName?: string | null;
  createdAt: string;
}

export type KnowledgeSourceKind =
  | 'paragraph'
  | 'heading'
  | 'listItem'
  | 'tableCell'
  | 'imageOcr';

export interface KnowledgeSourceRange {
  path: string;
  slideNumber?: number;
  bounds?: { x: number; y: number; width: number; height: number };
  kind: KnowledgeSourceKind;
  startOffset: number;
  endOffset: number;
  overlap: boolean;
  headingLevel?: number;
  list?: {
    listId?: string;
    listType: 'ordered' | 'unordered';
    level: number;
    itemIndex: number;
    marker?: string;
  };
}

export interface KnowledgeSourceRanges {
  version: 1;
  ranges: KnowledgeSourceRange[];
}

export interface KnowledgeSearchPreview {
  status: 'HIT' | 'NO_HIT';
  hits: {
    chunkId: string;
    knowledgeBaseId: string;
    documentId: string;
    documentTitle: string;
    content: string;
    startOffset: number | null;
    endOffset: number | null;
    sourceRanges: KnowledgeSourceRanges | null;
    score: number;
    visual?: KnowledgeVisualSource;
  }[];
}

export interface KnowledgeVisualSource {
  mimeType: string;
  location: { pageNumber?: number; slideNumber?: number; path?: string };
}

export interface KnowledgeCatalogState {
  items: KnowledgeBaseItem[];
  name: string;
  description: string;
  loading: boolean;
  saving: boolean;
  creatingBase: boolean;
  error: string;
  selectedId: string | null;
  selectedBase: KnowledgeBaseItem | undefined;
  selectedBaseStatus: KnowledgeBaseItem['status'] | undefined;
  deletingBase: boolean;
  updatingBaseStatus: boolean;
  canCreate: boolean;
}

export type KnowledgeTab = 'documents' | 'search';
export type DocumentSourceMode = 'text' | 'file';

export interface KnowledgeDocumentsState {
  activeTab: KnowledgeTab;
  documents: KnowledgeDocumentItem[];
  documentError: string;
  documentLoading: boolean;
  documentSaving: boolean;
  deletingDocumentId: string | null;
  addingDocument: boolean;
  sourceMode: DocumentSourceMode;
  documentTitle: string;
  documentText: string;
  documentFileName: string | null;
  selectedDocumentId: string | null;
  selectedDocument: KnowledgeDocumentItem | undefined;
  documentDrawerOpen: boolean;
  readyDocuments: KnowledgeDocumentItem[];
  hasProcessing: boolean;
}

export interface KnowledgeSearchState {
  query: string;
  searchResult: KnowledgeSearchPreview | null;
  contentByDocumentId: Record<string, string>;
  searching: boolean;
  searchError: string;
  canSearch: boolean;
}

export interface KnowledgeDocumentContentState {
  content: string | null;
  loading: boolean;
  error: string;
  hasMore?: boolean;
  totalLength?: number;
  sourceRanges: KnowledgeSourceRange[];
  sourceRangesLoading: boolean;
  sourceRangesError: string;
}

export interface KnowledgeActions {
  onSelectBase: (id: string) => void;
  onToggleCreate: () => void;
  onStartCreate: () => void;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  handleCreate: (event: FormEvent<HTMLFormElement>) => void;
  handleToggleBaseStatus: () => void;
  onEditKnowledgeBase: () => void;
  handleDeleteBase: () => void;
  onActiveTabChange: (tab: KnowledgeTab) => void;
  onToggleDocumentForm: () => void;
  onSourceModeChange: (mode: DocumentSourceMode) => void;
  onDocumentTitleChange: (value: string) => void;
  onDocumentTextChange: (value: string) => void;
  onDocumentFileChange: (file: File | null) => void;
  handleDocumentSubmit: (event: FormEvent<HTMLFormElement>) => void;
  handleRetry: (id: string) => void;
  onViewDocumentChunks: (id: string) => void;
  onCloseDocumentDrawer: () => void;
  handleDeleteDocument: (id: string) => void;
  onReadDocument: (id: string) => void;
  onSelectedDocumentChange: (id: string | null) => void;
  onQueryChange: (value: string) => void;
  handleSearch: (event: FormEvent<HTMLFormElement>) => void;
}

export interface KnowledgeViewProps {
  catalog: KnowledgeCatalogState;
  documentState: KnowledgeDocumentsState;
  documentContentState: KnowledgeDocumentContentState;
  searchState: KnowledgeSearchState;
  actions: KnowledgeActions;
  confirmation: ReactNode;
  fileInputRef: RefObject<HTMLInputElement | null>;
  getOriginalFileUrl: (documentId: string) => string;
  getVisualFileUrl?: (chunkId: string) => string;
  onBackToCenter: () => void;
  editDialogOpen: boolean;
  editName: string;
  editDescription: string;
  editSaving: boolean;
  onEditNameChange: (value: string) => void;
  onEditDescriptionChange: (value: string) => void;
  onEditSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCloseEditDialog: () => void;
}

export interface KnowledgeCenterAction {
  onToggleCreate: () => void;
  onNameChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  handleCreate: (event: FormEvent<HTMLFormElement>) => void;
  onOpenDetail: (id: string) => void;
  onOpenEdit: (id: string) => void;
}

export interface KnowledgeCenterViewProps {
  items: KnowledgeBaseItem[];
  editingItem: KnowledgeBaseItem | null;
  loading: boolean;
  error: string;
  name: string;
  description: string;
  saving: boolean;
  creatingBase: boolean;
  canCreate: boolean;
  actions: KnowledgeCenterAction;
}
