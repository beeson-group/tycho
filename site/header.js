const startSiteHeader = () => {
  for (const slot of document.querySelectorAll('[data-site-icon]')) slot.replaceChildren(tycho.icon(slot.dataset.siteIcon));

  const tip = document.createElement('div');
  Object.assign(tip, { className: 'site-tip', id: 'site-tip', hidden: true });
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let explained = null;
  const showTip = (anchor) => {
    explained = anchor;
    tip.textContent = anchor.dataset.tip;
    tip.hidden = false;
    tip.style.left = '0';
    const box = anchor.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const below = box.bottom + 6 + height <= innerHeight;
    tip.style.left = `${Math.max(8, Math.min(box.left, innerWidth - width - 8))}px`;
    tip.style.top = `${below ? box.bottom + 6 : Math.max(8, box.top - height - 6)}px`;
  };
  const hideTip = () => {
    explained = null;
    tip.hidden = true;
  };
  for (const anchor of document.querySelectorAll('.site-info[data-tip]')) {
    anchor.setAttribute('aria-describedby', 'site-tip');
    anchor.addEventListener('click', (event) => (explained === anchor && event.pointerType !== 'mouse' ? hideTip() : showTip(anchor)));
    anchor.addEventListener('pointerenter', (event) => event.pointerType === 'mouse' && showTip(anchor));
    anchor.addEventListener('pointerleave', (event) => event.pointerType === 'mouse' && hideTip());
    anchor.addEventListener('focus', () => anchor.matches(':focus-visible') && showTip(anchor));
    anchor.addEventListener('blur', hideTip);
  }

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
      if (!event.target.closest?.('.site-info')) hideTip();
      if (!header?.contains(event.target)) openMenu(false);
      if (!more?.contains(event.target)) openMore(false);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    hideTip();
    if (more?.hasAttribute('data-open') && moreButton.getClientRects().length) {
      openMore(false);
      moreButton.focus();
    } else if (header?.hasAttribute('data-open')) {
      openMenu(false);
      menu.focus();
    }
  });
  const followAnchor = () => {
    if (!explained) return;
    const { top, bottom } = explained.getBoundingClientRect();
    if (bottom <= 0 || top >= innerHeight) hideTip();
    else showTip(explained);
  };
  document.addEventListener('scroll', followAnchor, { capture: true, passive: true });
  addEventListener('resize', followAnchor);
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSiteHeader);
else startSiteHeader();
