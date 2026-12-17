import { createRoot } from 'react-dom/client';
import '../../../examples/web/styles.css';
import './styles.css';
import '../../../examples/web/conversation-outline.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
