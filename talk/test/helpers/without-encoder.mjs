export const WITHOUT_ENCODER = 'if (window.VideoEncoder) VideoEncoder.isConfigSupported = async (config) => ({ supported: false, config })';

export const withoutEncoder = (launch) => async (options) => {
  const browser = await launch(options);
  const newPage = async (...args) => {
    const page = await browser.newPage(...args);
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WITHOUT_ENCODER });
    return page;
  };
  return { ...browser, newPage };
};
