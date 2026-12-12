import type { ClientCategory, ClientProduct, DetectedClient } from '../types';

export const CATEGORY_LABELS = {
  desktop: '桌面端',
  cli: '终端 Agent',
  ide: 'IDE / 编辑器',
  extension: 'IDE 插件',
  orchestrator: '多智能体编排',
} satisfies Record<ClientCategory, string>;

export const CATEGORIES = Object.keys(CATEGORY_LABELS) as ClientCategory[];
export type CategoryFilter = 'all' | ClientCategory;

const aliases: Record<ClientCategory, string> = {
  desktop: '桌面版 desktop app',
  cli: '命令行 CLI',
  ide: 'editor',
  extension: '扩展 extension',
  orchestrator: '桌面编排 多智能体桌面应用 orchestrator harness',
};

const normalize = (text: string) => text.toLowerCase().replace(/[\s_/-]+/g, '');
const shortLabels = { ...CATEGORY_LABELS, desktop: '桌面版', cli: 'CLI', ide: 'IDE' };

export function productKey(client: DetectedClient, product?: ClientProduct) {
  return product ? client.id + ':' + product.category : client.id;
}

export interface ClientRow extends DetectedClient {
  guideKey: string;
  hint: string;
}

function row(client: DetectedClient, matches: ClientProduct[]): ClientRow {
  const product = matches.length === 1 ? matches[0] : undefined;
  const detected = client.products.filter((p) => p.detected);
  let hint = '';
  if (client.products.length > 1 && client.installed) {
    if (!detected.length) {
      hint = '仅检测到配置目录';
    } else if (detected.length > 1) {
      const scope = detected
        .filter((p) => p !== product)
        .map((p) => shortLabels[p.category])
        .join('、');
      hint = (product ? '与' : '') + scope + (client.id === 'trae' ? '同步' : '共用');
    }
  }
  return { ...client, name: product?.name ?? client.name, guideKey: productKey(client, product), hint };
}

// Filter products first, then emit at most one switch per configuration.
export function clientCatalog(clients: DetectedClient[], category: CategoryFilter, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).map(normalize).filter(Boolean);
  const visible: ClientRow[] = [];
  const missing: ClientRow[] = [];
  const counts = { all: 0, desktop: 0, cli: 0, ide: 0, extension: 0, orchestrator: 0 };

  for (const client of clients) {
    const matches = client.products.filter((p) => {
      const label = normalize([client.id, client.name, p.name, CATEGORY_LABELS[p.category], aliases[p.category]].join(' '));
      return terms.every((term) => label.includes(term));
    });
    const detected = matches.filter((p) => p.detected);
    const profileOnly = client.installed && matches.length === client.products.length
      && !client.products.some((p) => p.detected);
    if (detected.length || profileOnly) counts.all++;
    for (const p of detected) counts[p.category]++;

    const inCategory = (p: ClientProduct) => category === 'all' || p.category === category;
    const products = detected.filter(inCategory);
    if (products.length || (category === 'all' && profileOnly)) {
      visible.push(row(client, products));
    } else {
      const others = matches.filter(inCategory);
      if (others.length) missing.push(row(client, others));
    }
  }

  const connected = visible.filter((c) => c.connected);
  const manual = visible.filter((c) => c.status === 'manual');
  const rank = (c: ClientRow) => c.status === 'error' ? 0 : c.status === 'update_needed' ? 1 : 2;
  const ready = visible.filter((c) => !c.connected && c.status !== 'manual').sort((a, b) => rank(a) - rank(b));
  const batch = ready.filter((c) => c.status !== 'error');
  return { counts, connected, ready, manual, missing, batch };
}
