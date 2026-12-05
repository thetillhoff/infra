// Stash has no hook for a task or a file, so this handles the GraphQL calls of the UI.
(function () {
  'use strict';

  const { planGenerate, needsPrune, withKept, taskError } = window.SpriteHooks;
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
  const readLogs = async () => (await gql('{ logs { time level message } }')).logs;
  // Waits for a job and returns why it stopped, or null.
  async function result(jobId, after) {
    for (;;) {
      if (!((await gql('{ jobQueue { id } }')).jobQueue || []).some((j) => j.id === String(jobId))) return taskError(await readLogs(), after);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  const newestLog = async () => (await readLogs())[0]?.time || '';
  const report = (jobId, after) => result(jobId, after).then((error) => { if (error) window.alert(`Generate file sprites ${error}`); }).catch(log('the result of the sprite task is unknown'));

  const start = async (args) => (await gql('mutation ($args: Map) { runPluginTask(plugin_id: "file-sprites", task_name: "Generate file sprites", args_map: $args) }', { args: { ...args, mode: 'generate' } })).runPluginTask;
  // Starts the task. `done` resolves with the reason of a stop, or with null.
  async function generate(args) {
    const after = await newestLog();
    const id = await start(args);
    return { id, done: result(id, after) };
  }
  async function startAndReport(args) {
    const after = await newestLog();
    const id = await start(args);
    report(id, after);
    return id;
  }
  const purge = (dryRun) => operation({ mode: 'purge', dryRun });
  async function prune() {
    await gql('mutation { metadataCleanGenerated(input: { sprites: true, blobFiles: false, screenshots: false, transcodes: false, markers: false, imageThumbnails: false, dryRun: false }) }');
    await purge(false);
  }

  // After a delete by another plugin: only the sprites of those files, which is much faster than a full clean.
  async function remove(oshashes) {
    if (oshashes.length) await operation({ mode: 'remove', oshashes });
    await purge(false);
  }

  window.FileSprites = { generate, remove, withKeptSprites: (sceneIds, run) => withKept(sceneIds, run, ops) };

  const ok = async (res) => res.ok && !(await res.clone().json().catch(() => ({ errors: true }))).errors;
  const answer = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  async function runGenerate(input, init, body, variables) {
    const plan = planGenerate(variables.input);
    if (!plan.sprites) return nativeFetch(input, init);
    if (!plan.forward) {
      try { return answer({ data: { metadataGenerate: await startAndReport(plan.sprites) } }); } catch (e) { return answer({ errors: [{ message: e.message }] }); }
    }
    const res = await nativeFetch(input, { ...init, body: JSON.stringify({ ...body, variables: { ...variables, input: plan.forward } }) });
    if (await ok(res)) await startAndReport(plan.sprites).catch((e) => { log('the sprite task did not start')(e); window.alert(`The sprite task did not start: ${e.message}`); });
    return res;
  }

  window.fetch = async (input, init) => {
    let body = null;
    try { body = typeof init?.body === 'string' ? JSON.parse(init.body) : null; } catch { /* not a GraphQL call */ }
    const name = body?.operationName;
    const variables = body?.variables || {};
    if (name === 'MetadataGenerate') return runGenerate(input, init, body, variables);
    if (name === 'SceneMerge') return withKept(variables.input.source, () => nativeFetch(input, init), ops);
    // The button of the task in Settings, Tasks.
    if (name === 'RunPluginTask' && variables.plugin_id === 'file-sprites') {
      const after = await newestLog().catch(() => '');
      const started = await nativeFetch(input, init);
      const id = (await started.clone().json().catch(() => null))?.data?.runPluginTask;
      if (id) report(id, after);
      return started;
    }
    const res = await nativeFetch(input, init);
    if (needsPrune(name, variables) && (await ok(res))) prune().catch(log('the prune failed'));
    if (name === 'MetadataCleanGenerated' && variables.input?.sprites && (await ok(res))) purge(!!variables.input.dryRun).catch(log('the purge failed'));
    return res;
  };
})();
