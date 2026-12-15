const items = JSON.parse(document.querySelector(".maps").dataset.items);
for (const facts of document.querySelectorAll("tycho-readouts[data-values]")) {
  facts.items = items;
  for (const [key, value] of Object.entries(JSON.parse(facts.dataset.values)))
    facts.set(key, value);
}
