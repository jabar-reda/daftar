(function () {
  'use strict';

  const FONT_REVEAL_TIMEOUT_MS = 2000;

  // إخفاء المحتوى حتى جهوزية الخطوط لتلطيف وميض التبديل، مع مهلة أمان إن تعطلت الشبكة
  document.documentElement.classList.add('is-font-loading');
  const revealPage = () => {
    document.documentElement.classList.remove('is-font-loading');
    document.documentElement.classList.add('is-font-ready');
  };
  const revealTimer = setTimeout(revealPage, FONT_REVEAL_TIMEOUT_MS);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      clearTimeout(revealTimer);
      revealPage();
    });
  } else {
    revealPage();
  }

  const STORAGE_KEY = 'daftar_v1';
  /* مفتاح منفصل عن الملاحظات: عَلَم رؤية نافذة الترحيب */
  const POPUP_SEEN_KEY = 'daftar_seen_v1';
  const THEME_KEY = 'daftar_theme_v1';
  const SEARCH_DEBOUNCE_MS = 150;
  const ANNOUNCE_CLEAR_MS = 60;
  const HOUR_MS = 3600000;
  const DAY_MS = 86400000;
  /* سقف يمنع تضخم localStorage؛ قيمة واحدة تُطبَّق على حقلَي الإضافة والتعديل */
  const MAX_BODY_LENGTH = 5000;

  /* مدة الحركة تُقرأ من التوكن في styles.css ليكون هو المصدر الوحيد */
  const cssTimeMs = (name) => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const value = parseFloat(raw);
    if (Number.isNaN(value)) return 0;
    return raw.endsWith('ms') ? value : value * 1000;
  };

  /* يُقرأ عند الحاجة ليتبع تغيير إعداد النظام والصفحة مفتوحة */
  const prefersReducedMotion = () =>
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const entriesEl = document.getElementById('entries');
  const composer = document.getElementById('composer');
  const composerTitle = document.getElementById('composer-title');
  const composerBody = document.getElementById('composer-body');
  const searchInput = document.getElementById('search');
  const searchClear = document.getElementById('search-clear');
  const themeToggle = document.getElementById('theme-toggle');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');

  const getStoredTheme = () => {
    try {
      const t = localStorage.getItem(THEME_KEY);
      return t === 'dark' || t === 'light' ? t : null;
    } catch (e) {
      return null;
    }
  };

  const getPreferredTheme = () => {
    const stored = getStoredTheme();
    if (stored) return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  };

  const applyTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    if (themeColorMeta) {
      /* لون شريط التبويب يتبع توكن الخلفية في الوضع المفعّل */
      themeColorMeta.content = getComputedStyle(document.documentElement)
        .getPropertyValue('--bg').trim();
    }
    const isDark = theme === 'dark';
    themeToggle.setAttribute('aria-label', isDark ? 'تفعيل الوضع الفاتح' : 'تفعيل الوضع الداكن');
    themeToggle.setAttribute('title', isDark ? 'الوضع الفاتح' : 'الوضع الداكن');
  };

  applyTheme(getPreferredTheme());

  themeToggle.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (getStoredTheme()) return;
    applyTheme(e.matches ? 'dark' : 'light');
  });

  const announcer = document.getElementById('announcer');
  const confirmDialog = document.getElementById('confirm-dialog');
  const confirmDeleteBtn = document.getElementById('confirm-delete');
  const confirmCancelBtn = document.getElementById('confirm-cancel');
  const popupEl = document.getElementById('popup');

  let notes = [];
  let editingId = null;
  let searchQuery = '';
  let pendingDeleteId = null;

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // عنصر واحد مُعاد استخدامه، وinnerHTML لا يهرّب الاقتباسات الخطر داخل value="..."
  const escapeHost = document.createElement('div');
  const escapeHtml = (s) => {
    escapeHost.textContent = s ?? '';
    return escapeHost.innerHTML.replace(/"/g, '&quot;');
  };

  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // تمييز مطابقات البحث داخل نص مُهرَّب: نُهرّب كل جزء ثم نلف المطابقة فقط بـ <mark>
  const highlightHtml = (text, query) => {
    const raw = text ?? '';
    const q = (query || '').trim();
    if (!q) return escapeHtml(raw);
    const parts = raw.split(new RegExp(`(${escapeRegExp(q)})`, 'gi'));
    return parts.map((part, i) =>
      i % 2 === 1
        ? `<mark class="match">${escapeHtml(part)}</mark>`
        : escapeHtml(part)
    ).join('');
  };

  // تفريغ النص ثم ملؤه يعيد تشغيل إعلان aria-live للقارئات الشاشية
  const announce = (msg) => {
    announcer.textContent = '';
    setTimeout(() => { announcer.textContent = msg; }, ANNOUNCE_CLEAR_MS);
  };

  // منسّقان مُنشآن مرة واحدة بدل منسّق جديد لكل ملاحظة في كل رسم
  const DATE_FORMATTERS = {
    sameYear: new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long' }),
    otherYear: new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' })
  };

  const formatDate = (iso) => {
    const d = new Date(iso);
    const now = new Date();
    const sameYear = d.getFullYear() === now.getFullYear();
    return (sameYear ? DATE_FORMATTERS.sameYear : DATE_FORMATTERS.otherYear).format(d);
  };

  const save = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes));
      return true;
    } catch (e) {
      announce('تعذّر الحفظ؛ قد يكون التخزين ممتلئاً أو مُعطَّلاً');
      return false;
    }
  };

  // معرفات uid() حرف ورمز فقط ([a-z0-9])، وهذا يضمن سلامتها داخل القوالب ومحددات CSS
  const isValidNote = (n) => {
    if (!n || typeof n !== 'object') return false;
    if (typeof n.id !== 'string' || !/^[a-z0-9]+$/.test(n.id)) return false;
    if (typeof n.title !== 'string' || typeof n.body !== 'string') return false;
    if (!n.title && !n.body) return false;
    if (typeof n.createdAt !== 'string' || !n.createdAt.trim()) return false;
    return !Number.isNaN(new Date(n.createdAt).getTime());
  };

  const load = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        // تُهمَل المدخلات التالفة بدل أن يتعطل التطبيق كله، ولا تُكتب فوقها حفاظاً على بقيتها
        notes = Array.isArray(parsed) ? parsed.filter(isValidNote) : [];
      } else {
        // ملاحظتا ترحيب عند أول تشغيل فقط
        notes = [
          {
            id: uid(),
            title: 'من كتاب',
            body: 'الكتابة هي القراءة مرتين: مرة للفهم، ومرة للاحتفاظ بما يستحق الاحتفاظ.',
            createdAt: new Date(Date.now() - HOUR_MS).toISOString()
          },
          {
            id: uid(),
            title: '',
            body: 'فكرة قبل النوم: الأشياء الصغيرة التي لا نلاحظها هي التي تشكّل يومنا كله.',
            createdAt: new Date(Date.now() - DAY_MS).toISOString()
          }
        ];
        save();
      }
    } catch (e) { notes = []; }
  };

  const visibleNotes = () => {
    if (!searchQuery.trim()) return notes;
    const q = searchQuery.trim().toLowerCase();
    return notes.filter(n =>
      (n.title || '').toLowerCase().includes(q) ||
      (n.body || '').toLowerCase().includes(q)
    );
  };

  /* ترتيب العرض وحساب التركيز بعد الحذف يستخدمان نفس القائمة */
  const sortedVisibleNotes = () =>
    [...visibleNotes()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const renderEntry = (note) => {
    const isEditing = editingId === note.id;
    const hasTitle = note.title && note.title.trim();

    if (isEditing) {
      return `
        <article class="entry editing" data-id="${note.id}">
          <form class="entry-form" data-id="${note.id}">
            <input type="text" class="edit-title" value="${escapeHtml(note.title || '')}" placeholder="العنوان" maxlength="80" aria-label="العنوان">
            <textarea class="edit-body" placeholder="المحتوى" aria-label="المحتوى" maxlength="${MAX_BODY_LENGTH}">${escapeHtml(note.body || '')}</textarea>
            <div class="entry-form-actions">
              <button type="button" class="btn-text cancel">إلغاء</button>
              <button type="submit" class="btn-text save">حفظ</button>
            </div>
          </form>
        </article>`;
    }

    return `
      <article class="entry" data-id="${note.id}">
        ${hasTitle ? `<h2 class="entry-title">${highlightHtml(note.title, searchQuery)}</h2>` : ''}
        <p class="entry-body">${highlightHtml(note.body || '', searchQuery)}</p>
        <div class="entry-meta">
          <time class="entry-date" datetime="${escapeHtml(note.createdAt)}">${formatDate(note.createdAt)}</time>
        </div>
        <div class="entry-actions">
          <button type="button" class="act-edit" aria-label="تعديل الملاحظة" title="تعديل"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M11.7 1.3a1 1 0 0 1 1.4 0l1.6 1.6a1 1 0 0 1 0 1.4L5 14l-4 1 1-4z"/></svg></button>
          <button type="button" class="act-delete" aria-label="حذف الملاحظة" title="حذف"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9m0-9l-9 9"/></svg></button>
        </div>
      </article>`;
  };

  const render = () => {
    const list = sortedVisibleNotes();

    if (list.length === 0) {
      const msg = notes.length === 0
        ? 'لا توجد ملاحظات بعد. اكتب أول ملاحظة في الأعلى.'
        : 'لا توجد نتائج مطابقة.';
      entriesEl.innerHTML = `
        <div class="empty">
          <span class="empty-mark"></span>
          <p>${msg}</p>
        </div>`;
      return;
    }

    entriesEl.innerHTML = list.map(renderEntry).join('');
  };

  const startEdit = (id) => {
    editingId = id;
    render();
    const input = entriesEl.querySelector(`.entry[data-id="${id}"] .edit-title`);
    if (input) input.focus();
  };

  const cancelEdit = (id) => {
    editingId = null;
    render();
    const restoredEditBtn = entriesEl.querySelector(`.entry[data-id="${id}"] .act-edit`);
    if (restoredEditBtn) restoredEditBtn.focus();
  };

  const saveEdit = (form, id) => {
    const newTitle = form.querySelector('.edit-title').value.trim();
    const newBody = form.querySelector('.edit-body').value.trim();
    if (!newTitle && !newBody) {
      announce('الملاحظة فارغة، أضف نصاً أو عنواناً');
      return;
    }
    const idx = notes.findIndex(n => n.id === id);
    if (idx !== -1) {
      const previous = { title: notes[idx].title, body: notes[idx].body };
      notes[idx].title = newTitle;
      notes[idx].body = newBody;
      if (!save()) {
        Object.assign(notes[idx], previous);
        announce('تعذّر الحفظ؛ لم تُحفظ التعديلات');
        return;
      }
    }
    editingId = null;
    render();
    const savedEditBtn = entriesEl.querySelector(`.entry[data-id="${id}"] .act-edit`);
    if (savedEditBtn) savedEditBtn.focus();
    announce('حُفظت التعديلات');
  };

  const requestDelete = (id) => {
    pendingDeleteId = id;
    confirmDialog.showModal();
    confirmDeleteBtn.focus();
  };

  // مستمعان على الحاوية ينجوان من innerHTML، بدل ربط مستمع بكل زر في كل رسم
  entriesEl.addEventListener('click', (e) => {
    const action = e.target.closest('.act-edit, .act-delete, .cancel');
    if (!action || !entriesEl.contains(action)) return;
    const entryEl = action.closest('.entry');
    if (!entryEl) return;
    const id = entryEl.dataset.id;
    if (action.classList.contains('act-edit')) startEdit(id);
    else if (action.classList.contains('act-delete')) requestDelete(id);
    else cancelEdit(id);
  });

  entriesEl.addEventListener('submit', (e) => {
    const form = e.target.closest('.entry-form');
    if (!form) return;
    e.preventDefault();
    saveEdit(form, form.closest('.entry').dataset.id);
  });

  // حوار تأكيد الحذف: زر الحذف في القيد يفتحه، وزر «حذف» فيه يكمل العملية
  confirmDeleteBtn.addEventListener('click', () => {
    const id = pendingDeleteId;
    confirmDialog.close();
    const entryEl = entriesEl.querySelector(`.entry[data-id="${id}"]`);
    if (!entryEl) return;
    entryEl.classList.add('is-leaving');
    // مع تقليل الحركة تنتهي الحركة فوراً، فلا داعي للانتظار
    const waitMs = prefersReducedMotion() ? 0 : cssTimeMs('--delete-duration');
    setTimeout(() => {
      const sorted = sortedVisibleNotes();
      const removedIdx = sorted.findIndex(n => n.id === id);
      const nextFocusId = sorted[removedIdx + 1]?.id || sorted[removedIdx - 1]?.id || null;

      const storedIdx = notes.findIndex(n => n.id === id);
      const removed = notes[storedIdx];
      notes = notes.filter(n => n.id !== id);
      if (!save()) {
        if (removed) notes.splice(storedIdx, 0, removed);
        entryEl.classList.remove('is-leaving');
        announce('تعذّر الحفظ؛ لم تُحذف الملاحظة');
        return;
      }
      render();
      const nextFocusBtn = nextFocusId ? entriesEl.querySelector(`.entry[data-id="${nextFocusId}"] .act-edit`) : null;
      if (nextFocusBtn) {
        nextFocusBtn.focus();
      } else {
        composerTitle.focus();
      }
      announce('حُذفت الملاحظة');
    }, waitMs);
  });

  confirmCancelBtn.addEventListener('click', () => {
    confirmDialog.close();
  });

  // تنظيف الحالة عند أي إغلاق (زر إلغاء أو Esc) حتى لا يبقى معرّف حذف قديم
  confirmDialog.addEventListener('close', () => {
    pendingDeleteId = null;
  });

  // نافذة الترحيب: أول زيارة فقط، وأي إغلاق (زر أو Esc) يسجلها حتى لا تعود
  const popupSeen = () => {
    try {
      return localStorage.getItem(POPUP_SEEN_KEY) === '1';
    } catch (e) {
      // تخزين مُعطَّل: لا نُزعج المستخدم بنافذة تكرر في كل تحميل
      return true;
    }
  };
  const markPopupSeen = () => {
    try {
      localStorage.setItem(POPUP_SEEN_KEY, '1');
    } catch (e) {}
  };
  popupEl.addEventListener('close', markPopupSeen);
  if (!popupSeen()) {
    popupEl.showModal();
  }
  popupEl.querySelectorAll('.js-dismiss').forEach((btn) => {
    btn.addEventListener('click', () => popupEl.close());
  });

  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = composerTitle.value.trim();
    const body = composerBody.value.trim();

    if (!title && !body) {
      announce('اكتب شيئاً أولاً');
      composerBody.focus();
      return;
    }

    const note = {
      id: uid(),
      title,
      body,
      createdAt: new Date().toISOString()
    };
    notes.push(note);
    if (!save()) {
      notes.pop();
      announce('تعذّر الحفظ؛ لم تُضف الملاحظة');
      return;
    }

    composerTitle.value = '';
    composerBody.value = '';
    composerTitle.focus();
    editingId = null;

    if (searchQuery) {
      searchInput.value = '';
      searchQuery = '';
      searchClear.hidden = true;
    }

    render();
    const newEl = entriesEl.querySelector(`.entry[data-id="${note.id}"]`);
    if (newEl) newEl.classList.add('is-new');
    announce('أُضيفت الملاحظة');
  });

  // إضافة الملاحظة بـ Ctrl+Enter (أو ⌘+Enter على ماك) من أي حقل في النموذج
  [composerTitle, composerBody].forEach(el => {
    el.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        composer.dispatchEvent(new Event('submit'));
      }
    });
  });

  let searchTimer;
  searchInput.addEventListener('input', (e) => {
    searchClear.hidden = !e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchQuery = e.target.value;
      editingId = null;
      render();
    }, SEARCH_DEBOUNCE_MS);
  });

  searchClear.addEventListener('click', () => {
    clearTimeout(searchTimer);
    searchInput.value = '';
    searchClear.hidden = true;
    searchQuery = '';
    editingId = null;
    render();
  });

  composerBody.maxLength = MAX_BODY_LENGTH;

  load();
  render();
})();
