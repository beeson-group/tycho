import { readFileSync } from 'node:fs';

const schema = JSON.parse(readFileSync(new URL('../spec/scene.schema.json', import.meta.url), 'utf8'));
const reference = '../reference.md';
const anchor = (name) => `${reference}#ref-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
const sceneTypes = Object.fromEntries(['scene', ...Object.keys(schema.$defs)].map((name) => [name[0].toUpperCase() + name.slice(1), anchor(name)]));

export default {
  plugin: ['typedoc-plugin-markdown'],
  entryPoints: ['../web/src/index.ts'],
  tsconfig: '../web/tsconfig.json',
  skipErrorChecking: true,
  excludeExternals: true,
  externalPattern: ['**/node_modules/**', '**/scene.gen.ts'],
  externalSymbolLinkMappings: { '@beeson-group/tycho': sceneTypes },
  name: 'JavaScript reference',
  readme: 'none',
  router: 'module',
  disableSources: true,
  hideBreadcrumbs: true,
  hidePageHeader: true,
  hideGenerator: true,
  parametersFormat: 'table',
  interfacePropertiesFormat: 'table',
  classPropertiesFormat: 'table',
  typeAliasPropertiesFormat: 'table',
  typeDeclarationFormat: 'table',
  enumMembersFormat: 'table',
  treatWarningsAsErrors: true,
};
