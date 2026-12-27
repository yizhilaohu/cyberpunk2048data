import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { CommentsProvider } from './comments/CommentsContext.tsx';
import { DataProvider, fetchSource } from './data/DataContext.tsx';
import { steady } from './lib/steady.ts';
import { SelectionProvider } from './data/SelectionContext.tsx';
import './styles/tokens.css';
import './styles/app.css';
import './styles/reading.css';
import './styles/m1c.css';
import './styles/comments.css';
import './styles/segments.css';
import './styles/admin.css';
import './styles/change-graph.css';

const source = fetchSource(import.meta.env.BASE_URL, steady);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DataProvider source={source}>
      <SelectionProvider>
        <CommentsProvider>
          <App />
        </CommentsProvider>
      </SelectionProvider>
    </DataProvider>
  </StrictMode>,
);
