import { configureStore } from '@reduxjs/toolkit';
import modelReducer from './slices/modelSlice';
import coworkReducer from './slices/coworkSlice';
import skillReducer from './slices/skillSlice';
import mcpReducer from './slices/mcpSlice';
import quickActionReducer from './slices/quickActionSlice';
import voiceReducer from './slices/voiceSlice';
import agentReducer from './slices/agentSlice';
import scheduledTaskReducer from './slices/scheduledTaskSlice';
import imReducer from './slices/imSlice';

export const store = configureStore({
  reducer: {
    model: modelReducer,
    cowork: coworkReducer,
    skill: skillReducer,
    mcp: mcpReducer,
    quickAction: quickActionReducer,
    voice: voiceReducer,
    agent: agentReducer,
    scheduledTask: scheduledTaskReducer,
    im: imReducer,
  },
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch; 
