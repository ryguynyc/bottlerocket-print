import {useState} from 'preact/hooks';
import {newId} from './data.js';
import {change} from './api.js';

const COLUMNS = [['idea', 'Ideas'], ['doing', 'Doing'], ['done', 'Done']];
const KINDS = ['Video', 'Search', 'Press', 'Reviews', 'Partners', 'Authority', 'Social', 'Email', 'Other'];

/** Board for everything that brings people to the site but isn't about one product. */
export function Ideas({shopId, ideas, onChange}) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState('Video');
  const [who, setWho] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function put(fn) {
    setBusy(true); setErr('');
    try { onChange(await change(shopId, '$app', 'traffic_ideas', (cur) => fn(cur || ideas))); return true; } catch (e) { setErr(String(e.message || e)); return false; } finally { setBusy(false); }
  }
  const move = (id, state) => put((all) => all.map((x) => (x.id === id ? {...x, state} : x)));

  return (
    <s-stack direction="block" gap="base">
      {err && <s-banner tone="critical">{err}</s-banner>}
      <s-section heading="Add an idea to bring people to the site">
        <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="small" alignItems="end">
          <s-text-field label="Idea" value={text} onInput={(e) => setText(e.currentTarget.value)}></s-text-field>
          <s-select label="Kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>{KINDS.map((k) => <s-option key={k} value={k}>{k}</s-option>)}</s-select>
          <s-text-field label="Who is doing it (optional)" value={who} onInput={(e) => setWho(e.currentTarget.value)}></s-text-field>
          <s-box><s-button variant="primary" loading={busy} disabled={!text.trim()} onClick={async () => {
            if (await put((all) => [...all, {id: newId(), kind, text: text.trim(), who: who.trim(), state: 'idea'}])) { setText(''); setWho(''); }
          }}>Add</s-button></s-box>
        </s-grid>
      </s-section>
      <s-grid gridTemplateColumns="repeat(auto-fit, minmax(260px, 1fr))" gap="base" alignItems="start">
        {COLUMNS.map(([state, label], c) => (
          <s-section key={state} heading={`${label} (${ideas.filter((i) => i.state === state).length})`}>
            <s-stack direction="block" gap="small">
              {ideas.filter((i) => i.state === state).map((i) => (
                <s-box key={i.id} padding="small" border="base" borderRadius="base">
                  <s-stack direction="block" gap="small-200">
                    <s-stack direction="inline" gap="small-200"><s-badge>{i.kind}</s-badge>{i.who && <s-text color="subdued">{i.who}</s-text>}</s-stack>
                    <s-text>{i.text}</s-text>
                    <s-stack direction="inline" gap="small-200">
                      {c > 0 && <s-button variant="tertiary" icon="arrow-left" accessibilityLabel={`Move back to ${COLUMNS[c - 1][1]}: ${i.text}`} disabled={busy} onClick={() => move(i.id, COLUMNS[c - 1][0])}></s-button>}
                      {c < 2 && <s-button variant="tertiary" icon="arrow-right" accessibilityLabel={`Move to ${COLUMNS[c + 1][1]}: ${i.text}`} disabled={busy} onClick={() => move(i.id, COLUMNS[c + 1][0])}></s-button>}
                      <s-button variant="tertiary" icon="delete" accessibilityLabel={`Delete: ${i.text}`} disabled={busy} onClick={() => put((all) => all.filter((x) => x.id !== i.id))}></s-button>
                    </s-stack>
                  </s-stack>
                </s-box>
              ))}
            </s-stack>
          </s-section>
        ))}
      </s-grid>
    </s-stack>
  );
}
