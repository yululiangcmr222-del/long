import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App } from './App';
import { initTheme } from './theme';

initTheme();

createRoot(document.getElementById('root')!).render(<App />);
