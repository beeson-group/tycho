export function deckFrame(page, origin) {
  return async (expression) => {
    const { frameTree } = await page.send('Page.getFrameTree', {});
    const frame = (frameTree.childFrames ?? []).map((child) => child.frame).find((f) => f.securityOrigin === origin);
    if (!frame) return undefined;
    const { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'deck-test' });
    return (await page.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true })).result.value;
  };
}
