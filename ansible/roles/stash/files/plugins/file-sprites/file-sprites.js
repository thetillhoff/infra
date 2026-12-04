// Stash has no hook for a task or a file, so this handles the GraphQL calls of the UI.
(function () {
  'use strict';

  const { planGenerate, needsPrune, withKept } = window.SpriteHooks;
  const nativeFetch = window.fetch.bind(window);
  const log = (what) => (e) => console.error(`file-sprites: ${what}`, e);

  async function gql(query, variables) {
    const res = await nativeFetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    const json = await res.json();
    if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
    return json.data;
  }

  const operation = async (args) => (await gql('mutation ($args: Map) { runPluginOperation(plugin_id: "file-sprites", args: $args) }', { args })).runPluginOperation;
  const ops = {
    keep: async (sceneIds) => (await operation({ mode: 'keep', sceneIds })).token,
    restore: (token) => operation({ mode: 'restore', token }),
  };
  const generate = async (args) => (await gql('mutation ($args: Map) { runPluginTask(plugin_id: "file-sprites", task_name: "Generate file sprites", args_map: $args) }', { args: { ...args, mode: 'generate' } })).runPluginTask;
  const purge = (dryRun) => operation({ mode: 'purge', dryRun });
  async function prune() {
    await gql('mutation { metadataCleanGenerated(input: { sprites: true, blobFiles: false, screenshots: false, transcodes: false, markers: false, imageThumbnails: false, dryRun: false }) }');
    await purge(false);
  }

  window.FileSprites = { generate, prune, withKeptSprites: (sceneIds, run) => withKept(sceneIds, run, ops) };

  const ok = async (res) => res.ok && !(await res.clone().json().catch(() => ({ errors: true }))).errors;
  const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  async function runGenerate(input, init, body, variables) {
    const plan = planGenerate(variables.input);
    if (!plan.sprites) return nativeFetch(input, init);
    if (!plan.forward) {
      try { return answer({ data: { metadataGenerate: await generate(plan.sprites) } }); } catch (e) { return answer({ errors: [{ message: e.message }] }); }
    }
    const res = await nativeFetch(input, { ...init, body: JSON.stringify({ ...body, variables: { ...variables, input: plan.forward } }) });
    if (await ok(res)) await generate(plan.sprites).catch((e) => { log('the sprite task did not start')(e); window.alert(`The sprite task did not start: ${e.message}`); });
    return res;
  }

  window.fetch = async (input, init) => {
    let body = null;
    try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null; } catch { /* not a GraphQL call */ }
    const name = body?.operationName;
    const variables = body?.variables || {};
    if (name === 'MetadataGenerate') return runGenerate(input, init, body, variables);
    if (name === 'SceneMerge') return withKept(variables.input.source, () => nativeFetch(input, init), ops);
    const res = await nativeFetch(input, init);
    if (needsPrune(name, variables) && (await ok(res))) prune().catch(log('the prune failed'));
    if (name === 'MetadataCleanGenerated' && variables.input?.sprites && (await ok(res))) purge(!!variables.input.dryRun).catch(log('the purge failed'));
    return res;
  };
})();
