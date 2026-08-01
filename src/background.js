// Clicking the toolbar icon opens the side panel; the panel drives everything else itself.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
