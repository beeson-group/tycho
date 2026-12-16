const startObserverHeader = () => {
  for (const slot of document.querySelectorAll('[data-observer-icon]')) slot.replaceChildren(tycho.icon(slot.dataset.observerIcon));

  for (const anchor of document.querySelectorAll('.observer-info[data-tip]')) tycho.attachTip(anchor);

  const header = document.querySelector('header.observer');
  const menu = header?.querySelector('.observer-menu');
  const openMenu = (open) => {
    if (!menu) return;
    menu.setAttribute('aria-expanded', String(open));
    header.toggleAttribute('data-open', open);
  };
  menu?.addEventListener('click', () => openMenu(menu.getAttribute('aria-expanded') !== 'true'));
  const links = header?.querySelector('.observer-links');
  const page = links?.querySelector('.observer-page');
  const placePage = () => {
    const collapsed = menu.getClientRects().length > 0;
    if (collapsed === (links.lastElementChild === page)) return;
    if (collapsed) links.append(page);
    else links.querySelector('.observer-tools').after(page);
  };
  if (menu && page?.firstElementChild) {
    placePage();
    addEventListener('resize', placePage);
  }
  header?.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !header.contains(event.relatedTarget)) openMenu(false);
  });
  const more = header?.querySelector('.observer-more');
  const moreButton = more?.querySelector('.observer-more-button');
  const openMore = (open) => {
    if (!moreButton) return;
    moreButton.setAttribute('aria-expanded', String(open));
    more.toggleAttribute('data-open', open);
  };
  moreButton?.addEventListener('click', () => openMore(moreButton.getAttribute('aria-expanded') !== 'true'));
  more?.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !more.contains(event.relatedTarget)) openMore(false);
  });

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!header?.contains(event.target)) openMenu(false);
      if (!more?.contains(event.target)) openMore(false);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (more?.hasAttribute('data-open') && moreButton.getClientRects().length) {
      openMore(false);
      moreButton.focus();
    } else if (header?.hasAttribute('data-open')) {
      openMenu(false);
      menu.focus();
    }
  });
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserverHeader);
else startObserverHeader();
