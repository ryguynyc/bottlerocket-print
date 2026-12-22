import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useMemo, useState} from 'preact/hooks';
import {ITEMS, SCORED, brandKey, checksOf, pick, sales, scoreOf, soldOf, tabOf} from './data.js';
import {change, loadOrders, loadProducts, loadShop} from './api.js';
import {Workspace} from './Workspace.jsx';
import {Ideas} from './Ideas.jsx';

export default async () => {
  render(<App />, document.body);
};

const PER_PAGE = 25;
const START = {q: '', vendor: '', type: '', missing: '', sort: 'most', page: 0};
const day = (iso) => new Date(iso).toLocaleDateString('en-US', {month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York'});

function App() {
  const [products, setProducts] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [shop, setShop] = useState(null);
  const [sold, setSold] = useState(null); // {totals, since, gap}
  const [errs, setErrs] = useState([]);
  const [tab, setTab] = useState('live');
  const [view, setView] = useState(START);
  const [open, setOpen] = useState(null); // product id

  const problem = (what) => (e) => setErrs((x) => [...x, `${what}: ${e.message || e}`]);

  useEffect(() => {
    loadProducts((page) => setProducts((all) => [...all, ...page])).catch(problem('Some products did not load')).finally(() => setLoaded(true));
    loadShop().then(async (s) => {
      setShop(s);
      const r = sales(s.sales, await loadOrders(s.sales?.through));
      setSold(r);
      if (r.save) {
        // A colleague's page may have just done the same: keep whichever total reaches further.
        await change(s.id, '$app', 'sales_total', (cur) => (cur && cur.through >= r.save.through ? cur : r.save)).catch(() => null);
      }
    }).catch(problem('Sales or brand details did not load'));
  }, []);

  const rows = useMemo(() => products.map((p) => {
    const checks = checksOf(p, shop?.brands[brandKey(p.vendor)]);
    return {...p, tab: tabOf(p), checks, score: scoreOf(checks), sold: soldOf(sold?.totals, p)};
  }).filter((p) => p.tab), [products, shop, sold]);

  const count = (t) => rows.filter((r) => r.tab === t).length;
  const go = (t) => { setTab(t); setView(START); setOpen(null); };

  if (open) {
    const row = rows.find((r) => r.id === open);
    return (
      <Workspace key={open} id={open} row={row} shop={shop} soldSince={sold?.since}
        siblings={rows.filter((r) => r.vendor === row?.vendor && r.tab === 'live').length}
        twin={row?.tab === 'archived' && rows.some((r) => r.tab === 'live' && r.title === row.title)}
        onBack={() => setOpen(null)}
        onProduct={(p) => setProducts((all) => all.map((x) => (x.id === p.id ? p : x)))}
        onBrand={(key, value) => setShop((s) => ({...s, brands: {...s.brands, [key]: value}}))} />
    );
  }

  const tabs = [['live', `Carrying now (${count('live')})`], ['draft', `Not live yet (${count('draft')})`], ['ideas', 'Traffic ideas'], ['archived', `No longer carried (${count('archived')})`]];
  return (
    <s-page heading="Product checklist" inlineSize="large">
      <s-stack direction="block" gap="base">
      {errs.map((e) => <s-banner key={e} tone="critical">{e}. Refresh the page to try again.</s-banner>)}
      <s-stack direction="inline" gap="small-200">
        {tabs.map(([k, label]) => <s-button key={k} variant={tab === k ? 'primary' : 'secondary'} onClick={() => go(k)}>{label}</s-button>)}
      </s-stack>
      {tab === 'ideas'
        ? (shop ? <Ideas shopId={shop.id} ideas={shop.ideas} onChange={(ideas) => setShop((s) => ({...s, ideas}))} /> : <s-spinner accessibilityLabel="Loading"></s-spinner>)
        : <List rows={rows} tab={tab} view={view} setView={setView} loaded={loaded} sold={sold} onOpen={setOpen} />}
      </s-stack>
    </s-page>
  );
}

function List({rows, tab, view, setView, loaded, sold, onOpen}) {
  const set = (k) => (e) => { const value = e.currentTarget.value; setView((v) => ({...v, [k]: value, page: 0})); };
  const mine = rows.filter((r) => r.tab === tab);
  const vendors = [...new Set(mine.map((r) => r.vendor))].sort((a, b) => a.localeCompare(b));
  const types = [...new Set(mine.map((r) => r.productType).filter(Boolean))].sort();
  const shown = pick(rows, {...view, tab});
  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
  const page = Math.min(view.page, pages - 1);
  const need = (k) => mine.filter((r) => !r.checks[k]).length;
  const turn = (n) => setView((v) => ({...v, page: page + n}));

  return (
    <s-stack direction="block" gap="base">
      {tab === 'live' && (
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(150px, 1fr))" gap="base">
          {[['short', 'need a short video'], ['vlog', 'need a brand vlog'], ['recipe', 'need a recipe'], ['press', 'need a press quote'], ['bottle', 'need a bottle photo']].map(([k, label]) => (
            <s-clickable key={k} padding="base" background="base" border="base" borderRadius="base" accessibilityLabel={`Show products that ${label}`} onClick={() => setView({...START, missing: k})}>
              <s-heading>{loaded ? String(need(k)) : '…'}</s-heading>
              <s-text>{label}</s-text>
            </s-clickable>
          ))}
        </s-grid>
      )}
      {tab === 'archived' && <s-paragraph>Nothing here is deleted. Open a product to see everything it had, or to bring it back.</s-paragraph>}
      {tab === 'draft' && <s-paragraph>New products and drafts wait here until they go live in Shopify. You can already add to them.</s-paragraph>}
      <s-section padding="none" accessibilityLabel="Products">
        <s-box padding="base">
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(170px, 1fr))" gap="small">
            <s-search-field label="Search" labelAccessibilityVisibility="exclusive" placeholder="Search products or brands" value={view.q} onInput={set('q')}></s-search-field>
            <s-select label="Brand" labelAccessibilityVisibility="exclusive" value={view.vendor} onChange={set('vendor')}>
              <s-option value="">All brands</s-option>{vendors.map((v) => <s-option key={v} value={v}>{v}</s-option>)}
            </s-select>
            <s-select label="Category" labelAccessibilityVisibility="exclusive" value={view.type} onChange={set('type')}>
              <s-option value="">All categories</s-option>{types.map((v) => <s-option key={v} value={v}>{v}</s-option>)}
            </s-select>
            <s-select label="Missing" labelAccessibilityVisibility="exclusive" value={view.missing} onChange={set('missing')}>
              <s-option value="">Missing anything</s-option>{ITEMS.map((i) => <s-option key={i.key} value={i.key}>{`Missing: ${i.label}`}</s-option>)}
            </s-select>
            <s-select label="Order" labelAccessibilityVisibility="exclusive" value={view.sort} onChange={set('sort')}>
              <s-option value="most">Most sold first</s-option>
              <s-option value="least">Least sold first</s-option>
              <s-option value="todo">Least finished first</s-option>
              <s-option value="newest">Newest first</s-option>
              <s-option value="title">A to Z</s-option>
            </s-select>
          </s-grid>
        </s-box>
        <s-table paginate hasNextPage={page < pages - 1} hasPreviousPage={page > 0} onNextPage={() => turn(1)} onPreviousPage={() => turn(-1)} loading={!loaded && !mine.length}>
          <s-table-header-row>
            <s-table-header listSlot="primary">Product</s-table-header>
            <s-table-header listSlot="labeled">Sold</s-table-header>
            <s-table-header listSlot="labeled">Done</s-table-header>
            {ITEMS.map((i) => <s-table-header key={i.key} listSlot="labeled">{i.label}</s-table-header>)}
          </s-table-header-row>
          <s-table-body>
            {shown.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map((r) => (
              <s-table-row key={r.id}>
                <s-table-cell>
                  <s-stack direction="inline" gap="small" alignItems="center">
                    <s-thumbnail size="small" src={r.image} alt=""></s-thumbnail>
                    <s-box maxInlineSize="260px">
                      <s-link onClick={() => onOpen(r.id)}>{r.title}</s-link>
                      <s-paragraph color="subdued">{[r.vendor, r.productType].filter(Boolean).join(' · ')}</s-paragraph>
                    </s-box>
                  </s-stack>
                </s-table-cell>
                <s-table-cell>
                  <s-text type="strong">{sold ? String(r.sold[0]) : '…'}</s-text>
                  {r.sold[1] > 0 && <s-paragraph color="subdued">{`${r.sold[1]} order${r.sold[1] === 1 ? '' : 's'}`}</s-paragraph>}
                </s-table-cell>
                <s-table-cell><s-badge tone={r.score === SCORED.length ? 'success' : r.score < SCORED.length / 2 ? 'warning' : 'info'}>{`${r.score} of ${SCORED.length}`}</s-badge></s-table-cell>
                {ITEMS.map((i) => (
                  <s-table-cell key={i.key}>
                    {r.checks[i.key]
                      ? <s-icon type="check-circle-filled" tone="success"></s-icon>
                      : <s-button variant="tertiary" icon="plus" accessibilityLabel={`${r.title}: add ${i.label}`} onClick={() => onOpen(r.id)}></s-button>}
                  </s-table-cell>
                ))}
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        <s-box padding="base">
          {!shown.length && loaded && <s-paragraph>No products match.</s-paragraph>}
          <s-paragraph color="subdued">
            {loaded ? `${shown.length} product${shown.length === 1 ? '' : 's'}, page ${page + 1} of ${pages}. ` : 'Loading the rest of the products… '}
            {sold?.since ? `Sold counts paid Shopify orders since ${day(sold.since)}, without test orders or refunded items. ` : ''}
            {sold?.gap ? 'This page was not opened for two months, so some orders from that time are not counted. ' : ''}
            Back label is shown but does not count toward Done.
          </s-paragraph>
        </s-box>
      </s-section>
    </s-stack>
  );
}
