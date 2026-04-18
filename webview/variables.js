// @ts-nocheck
(function () {
  'use strict';

  const vscodeApi = acquireVsCodeApi();

  let variables = []; // [{name, value, enabled, secret}]
  let saveTimer = null;

  const addBtn      = document.getElementById('add-var-btn');
  const tbody       = document.getElementById('vars-tbody');
  const table       = document.getElementById('vars-table');
  const emptyState  = document.getElementById('vars-empty');
  const saveStatus  = document.getElementById('save-status');

  // ── Receive initial data ─────────────────────────────────────────────────
  window.addEventListener('message', event => {
    const msg = event.data;
    if (msg.type === 'loadVariables') {
      variables = (msg.variables || []).map(v => ({ ...v, secret: false }));
      render();
    }
  });

  // ── Add ──────────────────────────────────────────────────────────────────
  addBtn.addEventListener('click', () => {
    variables.push({ name: '', value: '', enabled: true, secret: false });
    render();
    // Focus the newly added name input
    const rows = tbody.querySelectorAll('tr');
    const last = rows[rows.length - 1];
    last?.querySelector('.var-name-input')?.focus();
  });

  // ── Render ───────────────────────────────────────────────────────────────
  function render() {
    tbody.innerHTML = '';

    if (variables.length === 0) {
      table.classList.add('hidden');
      emptyState.classList.remove('hidden');
      return;
    }
    table.classList.remove('hidden');
    emptyState.classList.add('hidden');

    variables.forEach((v, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML =
        // Enabled checkbox
        '<td class="col-enabled">' +
          '<input type="checkbox" ' + (v.enabled ? 'checked' : '') + ' data-i="' + i + '" class="var-enabled-cb" />' +
        '</td>' +
        // Name
        '<td class="col-name">' +
          '<input class="var-name-input" type="text" placeholder="VARIABLE_NAME" value="' + escHtml(v.name) + '" data-i="' + i + '" spellcheck="false" />' +
        '</td>' +
        // Value
        '<td class="col-value">' +
          '<div class="value-cell">' +
            '<input class="var-value-input' + (v.secret ? ' secret' : '') + '" ' +
              'type="' + (v.secret ? 'password' : 'text') + '" ' +
              'placeholder="value" value="' + escHtml(v.value) + '" data-i="' + i + '" spellcheck="false" />' +
            '<button class="toggle-secret-btn" data-i="' + i + '" title="' + (v.secret ? 'Show value' : 'Mask value') + '">' +
              (v.secret ? '&#128065;' : '&#128274;') +
            '</button>' +
          '</div>' +
        '</td>' +
        // Remove
        '<td class="col-actions">' +
          '<button class="remove-var-btn" data-i="' + i + '" title="Remove">&#10005;</button>' +
        '</td>';

      // Events
      tr.querySelector('.var-enabled-cb').addEventListener('change', e => {
        variables[+e.target.dataset.i].enabled = e.target.checked;
        scheduleSave();
      });
      tr.querySelector('.var-name-input').addEventListener('input', e => {
        variables[+e.target.dataset.i].name = e.target.value.trim();
        scheduleSave();
      });
      tr.querySelector('.var-value-input').addEventListener('input', e => {
        variables[+e.target.dataset.i].value = e.target.value;
        scheduleSave();
      });
      tr.querySelector('.toggle-secret-btn').addEventListener('click', e => {
        const idx = +e.target.dataset.i;
        variables[idx].secret = !variables[idx].secret;
        render(); // re-render to toggle input type
      });
      tr.querySelector('.remove-var-btn').addEventListener('click', e => {
        variables.splice(+e.target.dataset.i, 1);
        render();
        scheduleSave();
      });

      tbody.appendChild(tr);
    });
  }

  // ── Save (debounced 300ms) ───────────────────────────────────────────────
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
  }

  function save() {
    // Strip the local-only `secret` flag before sending to extension host
    const toSave = variables.map(({ name, value, enabled }) => ({ name, value, enabled }));
    vscodeApi.postMessage({ type: 'saveVariables', variables: toSave });
    showSaved();
  }

  function showSaved() {
    saveStatus.textContent = '✓ Saved';
    saveStatus.classList.add('visible');
    setTimeout(() => saveStatus.classList.remove('visible'), 1500);
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}());
