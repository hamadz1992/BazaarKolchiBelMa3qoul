(() => {
  const root = document.getElementById('root');
  const message = document.getElementById('message');
  const actions = document.getElementById('actions');
  const status = document.getElementById('status');

  const renderActions = (items) => {
    actions.replaceChildren();
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `btn ${item.className}`;
      button.dataset.choice = item.choice;
      button.textContent = item.label;
      actions.appendChild(button);
    }
  };

  actions.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-choice]');
    if (!button || button.disabled) return;
    for (const candidate of actions.querySelectorAll('button')) candidate.disabled = true;
    window.backupPromptAPI.choose(button.dataset.choice);
  });

  window.backupPromptAPI.onStatus((payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.state === 'busy') {
      root.classList.add('busy');
      message.textContent = 'يرجى الانتظار، يتم حفظ بياناتك بأمان. لن يغلق البرنامج حتى اكتمال العملية.';
      status.textContent = 'جارٍ إنشاء النسخة الاحتياطية…';
    } else if (payload.state === 'failure') {
      root.classList.remove('busy');
      message.textContent = `تعذر إنشاء النسخة الاحتياطية: ${String(payload.message || 'خطأ غير معروف')}`;
      renderActions([
        { choice: 'retry', label: 'إعادة المحاولة', className: 'primary' },
        { choice: 'exit', label: 'خروج بدون نسخة', className: 'secondary' },
        { choice: 'cancel', label: 'إلغاء', className: 'ghost' }
      ]);
    } else if (payload.state === 'retrying') {
      renderActions([
        { choice: 'save', label: 'حفظ نسخة والخروج', className: 'primary' },
        { choice: 'exit', label: 'خروج بدون حفظ', className: 'secondary' },
        { choice: 'cancel', label: 'إلغاء', className: 'ghost' }
      ]);
      root.classList.add('busy');
      message.textContent = 'يرجى الانتظار، يتم إعادة محاولة حفظ النسخة الاحتياطية.';
    }
  });
})();
