(() => {
  'use strict';
  const gallery = document.querySelector('.sect-gallery');
  if (!gallery) return;
  const controls = gallery.querySelector('[data-gallery-controls]');
  const search = controls.elements.q, pool = controls.elements.pool, phase = controls.elements.phase;
  const cards = [...gallery.querySelectorAll('[data-gallery-card]')];
  const sections = [...gallery.querySelectorAll('[data-gallery-phase]')];
  const levels = [...controls.querySelectorAll('[data-gallery-level]')];
  const count = gallery.querySelector('[data-gallery-count]'), empty = gallery.querySelector('[data-gallery-empty]');
  const languageLink = document.querySelector('header a.lang');
  const language = gallery.dataset.galleryLang, base = gallery.dataset.galleryBase;
  const normalize = value => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}]+/gu, ' ').trim();
  const data = new Map(cards.map(card => [card, {
    search: normalize(card.dataset.search), variants: JSON.parse(card.dataset.variants),
    name: card.querySelector('.sg-card-name').textContent
  }]));
  let selectedLevel = 1;
  function syncUrl() {
    const url = new URL(location.href);
    for (const [key, value] of [['q', search.value], ['pool', pool.value], ['phase', phase.value], ['level', selectedLevel === 1 ? '' : selectedLevel]]) {
      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
    }
    history.replaceState(null, '', url);
    if (languageLink) {const translated = new URL(languageLink.href); translated.search = url.search; languageLink.href = translated.href;}
  }
  function updateLevel() {
    for (const button of levels) button.setAttribute('aria-pressed', String(Number(button.dataset.galleryLevel) === selectedLevel));
    for (const card of cards) {
      const info = data.get(card);
      const cid = info.variants.find(id => Math.floor(id / 10000) % 100 + 1 === selectedLevel) || info.variants.at(-1);
      const actualLevel = Math.floor(cid / 10000) % 100 + 1;
      const label = gallery.dataset.levelTemplate.replace('{level}', actualLevel);
      const image = card.querySelector('img');
      const key = `${cid}_${language}`;
      if (image.dataset.cardKey !== key) {
        image.dataset.cardKey = key;
        image.removeAttribute('data-card-rendered');
        image.removeAttribute('data-card-error');
        image.src = window.YxpCards ? window.YxpCards.source(key) : `${base}/assets/cards/${key}.webp`;
      }
      image.alt = `${info.name} — ${label}`;
      card.querySelector('a').dataset.cardInstance = cid;
      card.querySelector('.sg-card-level').textContent = label;
    }
  }
  function update(writeUrl = true) {
    const terms = normalize(search.value).split(' ').filter(Boolean);
    let total = 0;
    for (const section of sections) {
      let visible = 0;
      for (const card of section.querySelectorAll('[data-gallery-card]')) {
        card.hidden = Boolean((pool.value && card.dataset.pool !== pool.value) ||
          (phase.value && section.dataset.galleryPhase !== phase.value) ||
          terms.some(term => !data.get(card).search.includes(term)));
        if (!card.hidden) visible++;
      }
      section.hidden = visible === 0;
      section.querySelector('[data-phase-count]').textContent = visible;
      total += visible;
    }
    count.textContent = total;
    empty.hidden = total !== 0;
    if (writeUrl) syncUrl();
  }
  function readUrl() {
    const query = new URLSearchParams(location.search);
    search.value = query.get('q') || '';
    pool.value = ['base', 'season'].includes(query.get('pool')) ? query.get('pool') : '';
    phase.value = [...phase.options].some(option => option.value === query.get('phase')) ? query.get('phase') : '';
    selectedLevel = [1, 2, 3].includes(Number(query.get('level'))) ? Number(query.get('level')) : 1;
    updateLevel(); update(false);
    if (languageLink) {const translated = new URL(languageLink.href); translated.search = location.search; languageLink.href = translated.href;}
  }
  controls.addEventListener('submit', event => event.preventDefault());
  controls.addEventListener('reset', event => {event.preventDefault();search.value = pool.value = phase.value = '';selectedLevel = 1;updateLevel();update();});
  search.addEventListener('input', () => update());
  pool.addEventListener('change', () => update());
  phase.addEventListener('change', () => update());
  levels.forEach(button => button.addEventListener('click', () => {selectedLevel = Number(button.dataset.galleryLevel);updateLevel();syncUrl();}));
  window.addEventListener('popstate', readUrl);
  readUrl(); controls.hidden = false;
})();
