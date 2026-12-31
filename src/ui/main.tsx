import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardApp } from './App.js';
import './styles.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <BoardApp />
    </StrictMode>,
  );
}
