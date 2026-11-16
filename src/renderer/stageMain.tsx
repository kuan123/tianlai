import 'react';
import ReactDOM from 'react-dom/client';
import VrmStageApp from './stage/VrmStageApp';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find stage root element');
}

ReactDOM.createRoot(rootElement).render(
<VrmStageApp />
);
