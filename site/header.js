const startSiteHeader = () => {
  for (const slot of document.querySelectorAll('[data-site-icon]')) slot.replaceChildren(tycho.icon(slot.dataset.siteIcon));

  for (const anchor of document.querySelectorAll('.site-info[data-tip]')) tycho.attachTip(anchor);

  const header = document.querySelector('header.site');
  const menu = header?.querySelector('.site-menu');
  const openMenu = (open) => {
    if (!menu) return;
    menu.setAttribute('aria-expanded', String(open));
    header.toggleAttribute('data-open', open);
  };
  menu?.addEventListener('click', () => openMenu(menu.getAttribute('aria-expanded') !== 'true'));
  const more = header?.querySelector('.site-more');
  const moreButton = more?.querySelector('.site-more-button');
  const openMore = (open) => {
    if (!moreButton) return;
    moreButton.setAttribute('aria-expanded', String(open));
    more.toggleAttribute('data-open', open);
  };
  moreButton?.addEventListener('click', () => openMore(moreButton.getAttribute('aria-expanded') !== 'true'));
  more?.addEventListener('focusout', (event) => {
    if (!more.contains(event.relatedTarget)) openMore(false);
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
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSiteHeader);
else startSiteHeader();
