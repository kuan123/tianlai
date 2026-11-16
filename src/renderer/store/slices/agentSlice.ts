import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { AgentConfig } from '../../types/agent';

interface AgentState {
  agents: AgentConfig[];
  currentAgentId: string | null;
  isLoading: boolean;
  error: string | null;
}

const initialState: AgentState = {
  agents: [],
  currentAgentId: null,
  isLoading: false,
  error: null,
};

const agentSlice = createSlice({
  name: 'agent',
  initialState,
  reducers: {
    setAgents: (state, action: PayloadAction<AgentConfig[]>) => {
      state.agents = action.payload;
    },
    setCurrentAgentId: (state, action: PayloadAction<string | null>) => {
      state.currentAgentId = action.payload;
    },
    addAgent: (state, action: PayloadAction<AgentConfig>) => {
      state.agents.push(action.payload);
    },
    updateAgentInList: (state, action: PayloadAction<AgentConfig>) => {
      const idx = state.agents.findIndex(a => a.id === action.payload.id);
      if (idx >= 0) {
        state.agents[idx] = action.payload;
      }
    },
    removeAgent: (state, action: PayloadAction<string>) => {
      state.agents = state.agents.filter(a => a.id !== action.payload);
      if (state.currentAgentId === action.payload) {
        const def = state.agents.find(a => a.isDefault);
        state.currentAgentId = def?.id ?? state.agents[0]?.id ?? null;
      }
    },
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoading = action.payload;
    },
    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },
  },
});

export const {
  setAgents,
  setCurrentAgentId,
  addAgent,
  updateAgentInList,
  removeAgent,
  setLoading,
  setError,
} = agentSlice.actions;

export default agentSlice.reducer;
