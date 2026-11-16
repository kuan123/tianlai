import 'react';
import ReactDOM from 'react-dom/client';
import AvatarApp from './avatar/AvatarApp';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Failed to find avatar root element');
}

ReactDOM.createRoot(rootElement).render(
<AvatarApp />
);
