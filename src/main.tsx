import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import '../extension/style.css';

if (new URLSearchParams(location.search).has('panel')) {
  document.body.classList.add('is-panel');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
