import { create } from 'zustand';
import type { ChatResp, ChatTool } from '../types/gateway';

export interface ChatMsg {
  id: number;
  role: 'user' | 'bot';
  text: string;
  images: string[];
  via?: 'agent' | 'analyst';
  note?: string;
  tools?: ChatTool[];
}
export interface ChatForm { agent: string; text: string }
export interface ChatLast { resp: ChatResp; ms: number }

interface LabState {
  chatSid: string;
  chatForm: ChatForm;
  patchChat: (p: Partial<ChatForm>) => void;
  chatLog: ChatMsg[];
  chatSeq: number;
  pushChat: (m: Omit<ChatMsg, 'id'>) => void;
  chatBusy: boolean;
  setChatBusy: (b: boolean) => void;
  chatError: string | null;
  setChatError: (e: string | null) => void;
  chatLast: ChatLast | null;
  setChatLast: (l: ChatLast | null) => void;
  clearChat: () => void;
}

const newSid = (): string => `lab-${Date.now().toString(36)}`;      // подходит под SAFE_NAME бэкенда: [A-Za-z0-9_.-]{1,80}

export const useLabStore = create<LabState>()((set) => ({
  chatSid: newSid(),
  chatForm: { agent: '', text: '' },
  patchChat: p => set(s => ({ chatForm: { ...s.chatForm, ...p } })),
  chatLog: [],
  chatSeq: 1,
  pushChat: m => set(s => ({ chatLog: [...s.chatLog, { ...m, id: s.chatSeq }], chatSeq: s.chatSeq + 1 })),
  chatBusy: false,
  setChatBusy: chatBusy => set({ chatBusy }),
  chatError: null,
  setChatError: chatError => set({ chatError }),
  chatLast: null,
  setChatLast: chatLast => set({ chatLast }),
  clearChat: () => set({ chatLog: [], chatLast: null, chatError: null, chatSid: newSid() }),
}));
