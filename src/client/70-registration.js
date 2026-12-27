    /* ------------------------------------------------------------------ *
     * Registration: the tab type, its body, the header action, and the
     * service face the body needs.
     * ------------------------------------------------------------------ */

    /** The guide card artwork for the tab type. */
    function KanbanArtwork(props) {
      return h(Icon, { name: 'kanban', size: props?.size ?? 16 })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)

        // Every locale the client ships, so the board follows the application
        // language instead of falling back to raw keys on a system locale we
        // did not cover.
        ctx.effect(() => ctx.locale.register(NS, {
          en: EN,
          ru: RU,
          zh: ZH,
          ja: JA,
          es: ES,
          fr: FR,
          de: DE,
          pt: PT,
        }), 'agent-team-viewer: dictionaries')

        /**
         * Read one projection value for any reachable session.
         * @param sessionId - the session id.
         * @param key - the projection key.
         * @returns the snapshot value, or undefined when unavailable.
         */
        const faceOf = (sessionId, key) => {
          try {
            const sessions = ctx.get('sessions')
            const binding = sessions?.binding?.(sessionId)
            const face = binding?.session?.projections?.faceOf?.(key)
            return typeof face?.getSnapshot === 'function' ? face.getSnapshot() : undefined
          } catch {
            // A session that is not initialized simply has no face.
            return undefined
          }
        }

        /**
         * Ask the session controller to load a session's full projections.
         * @param sessionId - the session id.
         * @returns nothing; failures are silent because the board degrades.
         */
        const refreshProjections = (sessionId) => {
          try {
            const sessions = ctx.get('sessions')
            const pending = sessions?.refreshProjections?.(sessionId)
            if (pending !== null && typeof pending === 'object' && typeof pending.catch === 'function') {
              pending.catch(() => {})
            }
          } catch {
            // Refreshing is an optimization; the list payload may already carry the value.
          }
        }

        /**
         * The sessions list snapshot, read lazily so a late service still answers.
         * @returns the list state, or undefined before the service is ready.
         */
        const listState = () => {
          try {
            const sessions = ctx.get('sessions')
            return typeof sessions?.list?.getSnapshot === 'function' ? sessions.list.getSnapshot() : undefined
          } catch {
            return undefined
          }
        }

        /**
         * Subscribe to sessions list changes without the slot's helper hook.
         * @param listener - called on every change.
         * @returns the disposer.
         */
        const subscribeList = (listener) => {
          try {
            const sessions = ctx.get('sessions')
            const off = typeof sessions?.list?.subscribe === 'function' ? sessions.list.subscribe(listener) : undefined
            return typeof off === 'function' ? off : () => {}
          } catch {
            return () => {}
          }
        }

        /**
         * Listeners woken when the optional cost-meter namespace appears or is
         * withdrawn. DSH 0.4 mounts a third-party Remote only when its client
         * plugin installs descriptors, which can happen after the board mounts.
         */
        const costWaiters = new Set()
        const notifyCostWaiters = () => {
          for (const listener of costWaiters) {
            try {
              listener()
            } catch {
              // One board listener must not keep the others from waking.
            }
          }
        }

        /**
         * Load the API money figures of the given sessions from cost-meter,
         * when that plugin is installed. Its ledger is USD; `apiCost` is the
         * real-money part and `cost` the plan-inclusive equivalent.
         * @param sessionIds - owning session ids.
         * @returns a map from session id to a normalized record, or null when the remote is absent.
         */
        const loadCosts = async (sessionIds) => {
          let service
          try {
            service = ctx.get(COST_REMOTE) ?? ctx.get('remote')?.costMeter
          } catch {
            service = undefined
          }
          if (service === null || service === undefined || typeof service !== 'object') return null
          const map = {}
          let answered = false
          for (const sessionId of sessionIds) {
            try {
              if (typeof service.getSessionCost === 'function') {
                const value = unwrapRpc(await service.getSessionCost(sessionId))
                answered = true
                if (value !== null && value !== undefined) map[sessionId] = normalizeCost(value)
              } else if (typeof service.getSessionListCosts === 'function') {
                const value = unwrapRpc(await service.getSessionListCosts({ sessionIds: [sessionId], period: 'total' }))
                answered = true
                const rows = Array.isArray(value) ? value : []
                for (const row of rows) {
                  const id = typeof row?.id === 'string' ? row.id : sessionId
                  map[id] = normalizeCost(row)
                }
              }
            } catch {
              // One unavailable session must not blank the whole column.
            }
          }
          return answered ? map : null
        }

        /**
         * Subscribe to availability changes of the optional cost-meter Remote.
         * @param listener - called when the namespace appears or is withdrawn.
         * @returns the unsubscribe function.
         */
        const subscribeCosts = (listener) => {
          if (typeof listener !== 'function') return () => {}
          costWaiters.add(listener)
          return () => { costWaiters.delete(listener) }
        }

        /**
         * The agent limit the profile row's Config asks for, read from the
         * settings document the Host serves. `agentsLimit` is declared volatile,
         * so the Host projects the live value into that document; the settings
         * surface is optional for a viewer, and an unanswered read keeps the
         * built-in default.
         * @returns the configured limit, or undefined when the profile supplies none.
         */
        const pluginLimit = async () => {
          try {
            const remote = ctx.get('remote')
            const settings = remote?.settings ?? ctx.get('remote:settings')
            if (settings === null || settings === undefined || typeof settings.describe !== 'function') return undefined
            const answer = await settings.describe()
            if (answer === null || typeof answer !== 'object' || answer.ok !== true) return undefined
            const namespaces = answer.value?.namespaces
            if (!Array.isArray(namespaces)) return undefined
            // The namespace is this bundle's own row id; a profile that renames
            // the row is still found by the field the row declares.
            const row = namespaces.find(entry => entry?.ns === SETTINGS_NAMESPACE)
              ?? namespaces.find(entry => typeof entry?.value?.[AGENTS_LIMIT_FIELD] === 'number')
            const value = row?.value?.[AGENTS_LIMIT_FIELD]
            return typeof value === 'number' && Number.isFinite(value) ? value : undefined
          } catch {
            // Without the settings surface the board keeps its built-in limit.
            return undefined
          }
        }

        /**
         * The client jobs service installed by the job controller, when the
         * profile has it. The board only attributes jobs — it never kills one
         * and never opens an output observation — so the service is a soft
         * dependency and every read below degrades to "nothing".
         * @returns the service, or undefined when it is absent.
         */
        const jobsService = () => {
          try {
            return ctx.get('jobs') ?? undefined
          } catch {
            return undefined
          }
        }

        /**
         * The current jobs snapshot: the rosters of every watched session and
         * the per-job observation views. The board reads the rosters only.
         * @returns the snapshot, or undefined when the service is absent.
         */
        const jobsSnapshot = () => {
          try {
            const state = jobsService()?.state
            return typeof state?.getSnapshot === 'function' ? state.getSnapshot() : undefined
          } catch {
            return undefined
          }
        }

        /**
         * Keep one session's roster current. The client service is
         * reference-counted, so watching the same session twice shares one
         * stream; the returned function releases this watcher's reference.
         * @param sessionId - the session whose visible jobs to mirror.
         * @returns the stop function, or undefined when the service is absent.
         */
        const watchJobs = (sessionId) => {
          try {
            const service = jobsService()
            return typeof service?.watchRows === 'function' ? service.watchRows(sessionId) : undefined
          } catch {
            return undefined
          }
        }

        /**
         * Subscribe to jobs snapshot changes while the board is mounted.
         * @param listener - called on every roster or observation change.
         * @returns the disposer; a no-op when the service is absent.
         */
        const subscribeJobs = (listener) => {
          try {
            const state = jobsService()?.state
            return typeof state?.subscribe === 'function' ? state.subscribe(listener) : () => {}
          } catch {
            return () => {}
          }
        }

        /**
         * The resource address the shipped subagent chat tab parses. The plugin
         * builds it internally and exports no helper, so the format is spelled
         * here: `dsh-resource://subagentchat/session/<child>?parent=<parent>&mode=<mode>`.
         * @param address - a `SubagentAddress` from `sessions.subagentAddress()`.
         * @returns the resource address string.
         */
        const agentChatAddress = (address) => 'dsh-resource://subagentchat/session/'
          + encodeURIComponent(address.childSessionId)
          + '?parent=' + encodeURIComponent(address.parentSessionId)
          + '&mode=' + encodeURIComponent(address.mode)

        /**
         * The file resource address the workspace file provider parses. The
         * shipped builder exports no client helper, so the format is spelled
         * here: `dsh-resource://file/session/<sessionId>/<path>[?host=<hostId>]`,
         * every id and path segment component-encoded, `:` literal for a
         * Windows drive. The 0.4 provider expects the path to be absolute and
         * carries a non-local execution host in the `host` query parameter.
         * @param sessionId - the session whose workspace root resolves the path.
         * @param path - an absolute path, either separator.
         * @param hostId - the selected execution host, or undefined for local.
         * @returns the resource address string.
         */
        const fileAddress = (sessionId, path, hostId) => 'dsh-resource://file/session/'
          + encodeURIComponent(sessionId)
          + '/'
          + String(path)
            .replace(/\\/g, '/')
            .replace(/^(?:\.\/)+/, '')
            .split('/')
            .map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':'))
            .join('/')
          + (typeof hostId === 'string' && hostId !== '' ? '?host=' + encodeURIComponent(hostId) : '')

        /**
         * Read the working directory and selected execution host of one Session.
         * An open binding carries the selected host; a list row is the fallback
         * for a Session that this view does not retain.
         * @param sessionId - the session whose workspace root owns the path.
         * @returns `{ cwd, hostId }`; a field is undefined when it is unknown.
         */
        const workspaceOf = (sessionId) => {
          let session
          try {
            const sessions = ctx.get('sessions')
            session = sessions?.binding?.(sessionId)?.session
          } catch {
            session = undefined
          }
          const host = faceOf(sessionId, 'workingDirectoryHost')
          if (host !== null && typeof host === 'object'
            && typeof host.id === 'string' && host.id !== ''
            && typeof host.cwd === 'string' && host.cwd !== '') {
            return { cwd: host.cwd, hostId: host.id }
          }
          let cwd
          try {
            if (typeof session?.workingDirectory === 'function') cwd = session.workingDirectory()
            if ((typeof cwd !== 'string' || cwd === '') && typeof session?.getSnapshot === 'function') {
              cwd = session.getSnapshot()?.cwd
            }
          } catch {
            cwd = undefined
          }
          if (typeof cwd !== 'string' || cwd === '') {
            const projected = faceOf(sessionId, 'workingDirectory')
            if (typeof projected === 'string' && projected !== '') cwd = projected
          }
          if (typeof cwd !== 'string' || cwd === '') {
            try {
              const state = listState()
              const row = state?.byId?.[sessionId]
              const projected = listProjection(state, sessionId, 'workingDirectory')
              if (typeof projected === 'string' && projected !== '') cwd = projected
              else if (typeof row?.cwd === 'string' && row.cwd !== '') cwd = row.cwd
            } catch {
              cwd = undefined
            }
          }
          return { cwd: typeof cwd === 'string' && cwd !== '' ? cwd : undefined, hostId: undefined }
        }

        /**
         * Whether a normalized path is absolute on any host the client serves.
         * @param path - a path with separators normalized to `/`.
         * @returns whether the path is absolute.
         */
        const isAbsolutePath = path => path.startsWith('/') || /^[A-Za-z]:\//.test(path)

        /**
         * Resolve a path against the Session's working directory. The 0.4
         * Workspace Files API requires an absolute location on every call, so a
         * relative path without a known directory has no location.
         * @param cwd - the Session's local or execution-host working directory.
         * @param path - the path to resolve, either separator.
         * @returns the absolute path, or undefined when it cannot be resolved.
         */
        const absolutePathOf = (cwd, path) => {
          const normalized = String(path).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
          if (isAbsolutePath(normalized)) return normalized
          if (typeof cwd !== 'string' || cwd === '') return undefined
          const base = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
          return base + '/' + normalized
        }

        /**
         * Resolve one task path into the Workspace Files location object.
         * @param sessionId - the session whose workspace owns the path.
         * @param path - a workspace-relative or absolute path, either separator.
         * @returns `{ location, folder }`, or undefined when no location can be named.
         */
        const resolveLocation = (sessionId, path) => {
          if (typeof sessionId !== 'string' || sessionId === '') return undefined
          if (typeof path !== 'string') return undefined
          const normalized = path.trim().replace(/\\/g, '/')
          if (normalized === '') return undefined
          const folder = normalized.endsWith('/')
          const target = folder ? normalized.replace(/\/+$/, '') : normalized
          if (target === '') return undefined
          const { cwd, hostId } = workspaceOf(sessionId)
          const absolute = absolutePathOf(cwd, target)
          if (absolute === undefined) return undefined
          const location = hostId === undefined ? { path: absolute } : { path: absolute, hostId }
          return { location, folder }
        }

        /**
         * The workspace-files Remote, read through the remote service property
         * so the namespace follows the Host's associated-service key.
         * @returns the namespace, or undefined when the Remote is absent.
         */
        const workspaceFilesService = () => {
          try {
            const remote = ctx.get('remote')
            const service = remote?.workspaceFiles ?? ctx.get('remote:workspaceFiles')
            return service === null || service === undefined ? undefined : service
          } catch {
            return undefined
          }
        }

        /**
         * Whether one workspace path exists, for the links the board draws.
         * A trailing separator names a folder, which is listed (folder
         * existence is workspace-scoped); every other path is `stat`ed as a
         * file, and a file miss is retried through `list` because an API may
         * not expose the directory kind on `stat`. The Remote answers with
         * `{ ok }` instead of throwing, so a missing path is `false`. An
         * absent namespace, an aborted call or an error that does not prove
         * absence is `undefined`: the caller then keeps its link, because a
         * viewer without the file API must not lose every link.
         * @param sessionId - the session whose workspace root owns the path.
         * @param path - workspace-relative or absolute path, either separator;
         *   relative paths resolve against the Session's working directory.
         * @param signal - optional abort signal from the caller.
         * @returns `true` when the file or folder exists, `false` when the
         *   Remote says it is missing, and `undefined` otherwise.
         */
        const checkLocalPath = async (sessionId, path, signal) => {
          try {
            if (typeof sessionId !== 'string' || sessionId === '') return undefined
            if (typeof path !== 'string') return undefined
            if (signal !== undefined && signal !== null && signal.aborted === true) return undefined
            const resolved = resolveLocation(sessionId, path)
            if (resolved === undefined) return undefined
            const service = workspaceFilesService()
            if (service === null || service === undefined) return undefined
            const { location, folder } = resolved
            const method = folder ? 'list' : 'stat'
            if (typeof service[method] !== 'function') return undefined
            const answer = await service[method](sessionId, location, signal)
            if (answer === null || typeof answer !== 'object') return undefined
            if (answer.ok === true) return true
            const code = answer.error?.code
            if (code === 'workspace-file/not-found') {
              // A file API may not expose the directory kind on `stat`, so a
              // file miss is only final for a trailing-slash folder; for a
              // bare path, a successful listing proves the folder exists.
              if (folder || typeof service.list !== 'function') return false
              const listing = await service.list(sessionId, location, signal)
              if (listing === null || typeof listing !== 'object') return undefined
              if (listing.ok === true) return true
              if (listing.error?.code === 'workspace-file/not-found') return false
              return undefined
            }
            // The path exists as the other kind, so its link still resolves.
            if (code === 'workspace-file/not-regular-file') {
              return answer.error?.details?.kind === 'directory' ? true : undefined
            }
            if (code === 'workspace-file/not-directory') {
              return answer.error?.details?.kind === 'file' ? true : undefined
            }
            // `outside-workspace`, `too-large`, `gateway/*` and a carrier
            // failure prove nothing about the path, so the link stays.
            return undefined
          } catch {
            // An aborted or failed call proves nothing about the path.
            return undefined
          }
        }

        /**
         * Open one write scope of a task in the workspace. A file opens the
         * shipped file resource; a folder opens the Files page, because that
         * page accepts no path. The 0.4 file address requires an absolute path
         * and carries the selected execution host, so a relative scope resolves
         * against the Session's working directory first. Navigation is
         * best-effort: a missing sidebar, directory or address falls back to
         * the Files page and never throws into the read-only board.
         * @param sessionId - the session whose workspace root owns the path.
         * @param path - the task's write scope.
         * @returns nothing.
         */
        const openFileLink = (sessionId, path) => {
          if (typeof sessionId !== 'string' || sessionId === '') return
          if (typeof path !== 'string' || path === '') return
          const folder = path.endsWith('/') || path.endsWith('\\')
          const openFilesTab = () => {
            try {
              const sidebar = ctx.get('sidebarRight')
              if (sidebar !== null && sidebar !== undefined && typeof sidebar.openTab === 'function') {
                sidebar.openTab('files')
              }
            } catch {
              // The Files page is a convenience; a closed panel is not an error.
            }
          }
          if (folder) {
            openFilesTab()
            return
          }
          const resolved = resolveLocation(sessionId, path)
          if (resolved === undefined) {
            openFilesTab()
            return
          }
          try {
            const sidebar = ctx.get('sidebarRight')
            if (sidebar !== null && sidebar !== undefined && typeof sidebar.openResource === 'function') {
              sidebar.openResource(fileAddress(sessionId, resolved.location.path, resolved.location.hostId))
              return
            }
          } catch {
            // An unopenable address falls back to the workspace page below.
          }
          openFilesTab()
        }

        /**
         * Go to a subagent: open its chat beside the board, or switch the main
         * column to it. This only navigates — the board is still a viewer.
         * @param agentId - the subagent's Session id.
         * @param target - `'aside'` (right panel) or `'main'` (conversation).
         * @returns nothing.
         */
        const openAgent = (agentId, target) => {
          try {
            const sessions = ctx.get('sessions')
            const address = typeof sessions?.subagentAddress === 'function'
              ? sessions.subagentAddress(agentId)
              : undefined
            const workspace = ctx.get('uiWorkspace')
            const openMain = () => {
              if (workspace !== null && workspace !== undefined && typeof workspace.openSession === 'function') {
                workspace.openSession(address === undefined ? agentId : address)
              }
            }
            if (target === 'main') {
              openMain()
              return
            }
            const sidebar = ctx.get('sidebarRight')
            if (address !== undefined && sidebar !== null && sidebar !== undefined
              && typeof sidebar.openResource === 'function') {
              sidebar.openResource(agentChatAddress(address), { kind: 'subagentchat', preferNewPane: true })
              return
            }
            openMain()
          } catch {
            // Navigation is best-effort: a closed panel must not swallow the click.
          }
        }

        /**
         * Translate a label in the shipped subagent plugin's namespace, so the
         * board says "running" / "one-shot" exactly as the Subagents menu does.
         * @param key - the key inside that namespace.
         * @param fallback - English text used when the namespace is unavailable.
         * @returns the label.
         */
        const agentLabel = (() => {
          let bound
          try {
            bound = ctx.locale.bind(AGENT_NS)
          } catch {
            bound = undefined
          }
          return (key, fallback) => {
            if (typeof bound !== 'function') return fallback
            try {
              const value = bound(key)
              return typeof value === 'string' && value !== '' && value !== key ? value : fallback
            } catch {
              return fallback
            }
          }
        })()

        /**
         * The prose of one Assistant row: its `text` blocks joined in order.
         * Reasoning and tool-call blocks are not part of a written report.
         * @param row - one Chat row.
         * @returns the trimmed text; '' when the row carries none.
         */
        const answerTextOf = (row) => {
          const blocks = row?.data?.blocks
          if (!Array.isArray(blocks)) return ''
          return blocks
            .filter(block => block !== null && typeof block === 'object'
              && block.kind === 'text' && typeof block.text === 'string')
            .map(block => block.text)
            .join('')
            .trim()
        }

        /**
         * Read the materialized rows of one Chat snapshot, without throwing.
         * A hidden row is included: folded process output still carries the
         * answer and the tool calls.
         * @param snapshot - a ChatSnapshot from `uiConversation.target('chat')`.
         * @returns the rows; [] when the snapshot is absent or unreadable.
         */
        const chatRowsOf = (snapshot) => {
          const store = snapshot?.nodes
          if (store === null || store === undefined || typeof store.values !== 'function') return []
          try {
            return Array.from(store.values())
          } catch {
            return []
          }
        }

        /**
         * The Turn one Chat row belongs to. A settled Tool result drops the
         * Turn from its payload, so the row's engine-owned Location carries it;
         * Assistant rows and running Tool calls also publish it in their data.
         * @param row - one Chat row.
         * @returns the Turn number, or undefined when the row has none.
         */
        const turnOfRow = (row) => {
          const data = row?.data
          if (typeof data?.turn === 'number') return data.turn
          if (typeof data?.root?.turn === 'number') return data.root.turn
          const location = row?.location
          if (location !== null && typeof location === 'object') {
            if (location.kind === 'step' && typeof location.turn?.turn === 'number') return location.turn.turn
            if (location.kind === 'turn' && typeof location.turn?.turn === 'number') return location.turn.turn
          }
          return undefined
        }

        /**
         * The last non-empty Assistant text row of a snapshot, in anchor order.
         * The navigation preview is deliberately not used — it is bounded and
         * loses the answer.
         * @param snapshot - a ChatSnapshot from `uiConversation.target('chat')`.
         * @returns the trimmed answer text, or undefined when there is none.
         */
        const finalAnswerOf = (snapshot) => {
          const answers = []
          for (const row of chatRowsOf(snapshot)) {
            if (row === null || row === undefined || row.kind !== CHAT_ASSISTANT_KIND) continue
            const text = answerTextOf(row)
            if (text === '') continue
            answers.push({ anchor: num(row.anchorSeq), text })
          }
          if (answers.length === 0) return undefined
          answers.sort((left, right) => left.anchor - right.anchor)
          return answers[answers.length - 1].text
        }

        /**
         * The Turn in which one task was completed, read from the owning
         * agent's own chat.
         *
         * A Task record carries no report, so the shipped Team tool is the only
         * durable link between a task and what its owner wrote: the completion
         * is a `team_task_update` call whose arguments name the task id and the
         * `complete` action, and that call belongs to exactly one Turn. The
         * newest matching call wins, so a reopened and completed again task
         * reports its last run.
         * @param snapshot - a ChatSnapshot from `uiConversation.target('chat')`.
         * @param taskId - the Team task id.
         * @returns the Turn number, or undefined when that call is outside the
         *   loaded history window (the page is bounded, so an old task can
         *   have left it).
         */
        const completionTurnOf = (snapshot, taskId) => {
          if (typeof taskId !== 'string' || taskId === '') return undefined
          let found
          for (const row of chatRowsOf(snapshot)) {
            if (row === null || typeof row !== 'object' || row.kind !== CHAT_TOOL_KIND) continue
            const root = row.data?.root
            if (root === null || typeof root !== 'object') continue
            const raw = typeof root.call?.argsRaw === 'string' && root.call.argsRaw !== ''
              ? root.call.argsRaw
              : (typeof root.argsRaw === 'string' ? root.argsRaw : '')
            if (raw === '') continue
            let args
            try {
              args = JSON.parse(raw)
            } catch {
              continue
            }
            if (args === null || typeof args !== 'object') continue
            if (args.action !== TASK_COMPLETE_ACTION || args.task_id !== taskId) continue
            const turn = turnOfRow(row)
            if (turn === undefined) continue
            const anchor = num(row.anchorSeq)
            if (found === undefined || anchor >= found.anchor) found = { anchor, turn }
          }
          return found?.turn
        }

        /**
         * The closing answer of one Turn: the last non-empty Assistant text row
         * of that Turn, in anchor order. That is the message the agent wrote as
         * the report for the work it finished in the Turn.
         * @param snapshot - a ChatSnapshot from `uiConversation.target('chat')`.
         * @param turn - the Turn number.
         * @returns the trimmed answer text, or undefined when the Turn has none.
         */
        const turnAnswerOf = (snapshot, turn) => {
          const answers = []
          for (const row of chatRowsOf(snapshot)) {
            if (row === null || row === undefined || row.kind !== CHAT_ASSISTANT_KIND) continue
            if (turnOfRow(row) !== turn) continue
            const text = answerTextOf(row)
            if (text === '') continue
            answers.push({ anchor: num(row.anchorSeq), text })
          }
          if (answers.length === 0) return undefined
          answers.sort((left, right) => left.anchor - right.anchor)
          return answers[answers.length - 1].text
        }

        /**
         * The report one task owns. A task whose completion call is in the
         * loaded chat window reports that Turn's closing answer and only it, so
         * several tasks of one agent each get their own message instead of the
         * agent's newest one; a Turn that produced no text reports nothing
         * rather than another task's answer. When the completion call has left
         * the bounded history page, the agent's latest answer is the only
         * evidence left, so the board keeps showing it.
         * @param snapshot - a ChatSnapshot from `uiConversation.target('chat')`.
         * @param taskId - the Team task id.
         * @returns the trimmed report text, or undefined.
         */
        const taskAnswerOf = (snapshot, taskId) => {
          const turn = completionTurnOf(snapshot, taskId)
          if (turn === undefined) return finalAnswerOf(snapshot)
          return turnAnswerOf(snapshot, turn)
        }

        /**
         * The answer inside one Chat target, read without throwing.
         * @param chat - the Chat target source from `assembly.target('chat')`.
         * @param taskId - the Team task id whose report is wanted, or undefined
         *   for the agent's latest answer.
         * @returns the answer text, or undefined when the target is absent,
         *   unreadable or still empty.
         */
        const chatAnswerOf = (chat, taskId) => {
          try {
            const snapshot = chat?.getSnapshot?.()
            return taskId === undefined ? finalAnswerOf(snapshot) : taskAnswerOf(snapshot, taskId)
          } catch {
            return undefined
          }
        }

        /**
         * Wait for one Chat target to publish a non-empty answer for the
         * requested task.
         *
         * Retaining a never-opened agent starts its history opening in the
         * background, so the first synchronous snapshot is empty. Subscribing
         * to the target activates its view builder and wakes the caller on the
         * first conversation publication; the caller therefore settles on the
         * first answer this task owns, the initial open's failure, or the
         * bounded timeout. The wait is one-shot and never rejects; the caller
         * releases the retained reference in its own `finally`.
         * @param chat - the Chat target source.
         * @param reference - the retained Session reference; its `ready` may fail.
         * @param taskId - the Team task id whose report is wanted, or undefined
         *   for the agent's latest answer.
         * @returns the answer text, or undefined.
         */
        const waitForChatAnswer = (chat, reference, taskId) => new Promise(resolve => {
          let settled = false
          let off
          let timer
          const finish = (value) => {
            if (settled) return
            settled = true
            if (timer !== undefined && typeof clearTimeout === 'function') clearTimeout(timer)
            try {
              if (typeof off === 'function') off()
            } catch {
              // A source that already ended needs no unsubscribe.
            }
            resolve(value)
          }
          const read = () => {
            const answer = chatAnswerOf(chat, taskId)
            if (answer !== undefined) finish(answer)
            return answer
          }
          try {
            off = chat.subscribe(read)
          } catch {
            finish(undefined)
            return
          }
          // The builder may publish an answer from inside subscribe, before
          // the unsubscribe handle was assigned; release it now.
          if (settled) {
            try {
              if (typeof off === 'function') off()
            } catch {
              // A source that already ended needs no unsubscribe.
            }
            return
          }
          // A builder may fill synchronously inside subscribe.
          if (read() !== undefined) return
          if (typeof setTimeout === 'function') {
            timer = setTimeout(() => { finish(chatAnswerOf(chat, taskId)) }, REPORT_WAIT_MS)
          }
          const ready = reference === undefined || reference === null ? undefined : reference.ready
          if (ready !== null && typeof ready === 'object' && typeof ready.then === 'function') {
            ready.then(
              () => { read() },
              () => { finish(undefined) },
            )
          } else if (timer === undefined) {
            // No clock to bound the wait: report the empty state now.
            finish(undefined)
          }
        })

        /**
         * Read one task's report from its owner's chat, without opening a tab.
         *
         * The task record carries no report, so the answer is read from the
         * live conversation: retain the session, resolve its Chat target, and
         * pick the closing answer of the Turn that completed this task. That
         * link is what keeps two tasks of one agent from sharing the agent's
         * newest message. A never-opened session's history is still opening, so
         * the first snapshot is empty; the read then waits briefly for the
         * target to publish an answer for this task. The retained reference is
         * released in `finally`. A missing service, an unopened session, an
         * open that fails or a timeout resolves to undefined rather than
         * rejecting, so the dialog shows its empty state.
         * @param agentId - the owner session id.
         * @param taskId - the Team task id whose report is wanted; omitted only
         *   asks for the agent's latest answer.
         * @returns the report text, or undefined.
         */
        const loadAgentReport = async (agentId, taskId) => {
          let reference
          try {
            if (typeof agentId !== 'string' || agentId === '') return undefined
            const sessions = ctx.get('sessions')
            if (sessions === null || sessions === undefined || typeof sessions.retain !== 'function') return undefined
            const address = typeof sessions.subagentAddress === 'function'
              ? sessions.subagentAddress(agentId)
              : undefined
            // A Lead owner has no subagent address, but its identity is a
            // valid retain target too. The Conversation binding folds the
            // event window only while some reference retains its
            // `conversation` facet; without it the Chat target stays empty
            // even after the history has fully opened.
            reference = sessions.retain(address ?? agentId, {
              source: 'agent-team-viewer',
              facets: { conversation: true },
            })
            const binding = reference?.binding
            if (binding === null || binding === undefined) return undefined
            const conversation = ctx.get('uiConversation')
            if (conversation === null || conversation === undefined
              || typeof conversation.binding !== 'function') return undefined
            const assembly = conversation.binding(binding)
            if (assembly === null || assembly === undefined || typeof assembly.target !== 'function') return undefined
            const chat = assembly.target('chat')
            if (chat === null || chat === undefined || typeof chat.getSnapshot !== 'function') return undefined
            const immediate = chatAnswerOf(chat, taskId)
            if (immediate !== undefined) return immediate
            if (typeof chat.subscribe !== 'function') return undefined
            return await waitForChatAnswer(chat, reference, taskId)
          } catch {
            // The report is optional context; a failure is an empty tab.
            return undefined
          } finally {
            try {
              if (reference !== undefined && typeof reference.release === 'function') reference.release()
            } catch {
              // Releasing a reference that already ended is harmless.
            }
          }
        }

        /**
         * The newest `turn/end` event in one durable session window. The event
         * log is the only place a failed turn is durably recorded; a later
         * successful turn closes the turn and therefore clears the mark.
         * @param entries - `SessionEventWindow.entries` from a binding.
         * @returns the newest `turn/end` event, or undefined when the window
         *   is empty or still opening.
         */
        const lastTurnEndOf = (entries) => {
          if (!Array.isArray(entries)) return undefined
          for (let index = entries.length - 1; index >= 0; index -= 1) {
            const entry = entries[index]
            const event = entry?.type === 'event' ? entry.event : undefined
            if (event?.type === 'turn/end') return event
          }
          return undefined
        }

        /**
         * The user-facing text of one turn failure. A provider's `AUTH` message
         * may echo a credential fragment, so the shipped Chat projection drops
         * it; this board mirrors that and shows the localized label instead.
         * @param failure - the `LlmFailure` on a turn/end error reason.
         * @returns the message text, never empty.
         */
        const errorMessageOf = (failure) => {
          const rawCode = typeof failure?.code === 'string' ? failure.code : ''
          const code = rawCode.toUpperCase()
          if (code !== 'AUTH') {
            const raw = typeof failure?.message === 'string' ? failure.message.trim() : ''
            if (raw !== '') return raw
          }
          if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA') return t('errorQuota')
          if (code === 'AUTH') return t('errorAuth')
          return t('errorTurnFailed')
        }

        /**
         * Wait for a retained session's initial open, bounded by a short timer
         * so a slow or failed open cannot pin the board. The caller releases
         * the reference in its own `finally`.
         * @param reference - the retained session reference.
         * @param signal - optional caller abort signal.
         * @returns nothing; never rejects.
         */
        const waitForSessionReady = (reference, signal) => new Promise(resolve => {
          const ready = reference?.ready
          if (ready === null || typeof ready !== 'object' || typeof ready.then !== 'function') {
            resolve()
            return
          }
          let settled = false
          let timer
          let onAbort
          const finish = () => {
            if (settled) return
            settled = true
            if (timer !== undefined && typeof clearTimeout === 'function') clearTimeout(timer)
            if (onAbort !== undefined && signal !== undefined && signal !== null
              && typeof signal.removeEventListener === 'function') {
              signal.removeEventListener('abort', onAbort)
            }
            resolve()
          }
          if (typeof setTimeout === 'function') timer = setTimeout(finish, SESSION_ERROR_WAIT_MS)
          if (signal !== undefined && signal !== null && typeof signal.addEventListener === 'function') {
            onAbort = finish
            if (signal.aborted === true) finish()
            else signal.addEventListener('abort', onAbort, { once: true })
          }
          // Without a clock there is nothing to bound the wait, so read the
          // first snapshot now instead of holding the reference indefinitely.
          if (timer === undefined) finish()
          else ready.then(finish, finish)
        })

        /**
         * Read the newest failed turn of one agent session from its durable
         * event log. The session is retained only for this read, so its history
         * opens in the background; a never-opened session's first snapshot is
         * empty, and the read then waits briefly for `reference.ready`. No
         * projection carries the error, and the session's chat tree is not
         * activated.
         * @param agentId - the agent's Session id.
         * @param signal - optional abort signal from the board mount.
         * @returns `{ message, code, at }`, or undefined when the last turn did
         *   not fail, or when the read is aborted or unavailable.
         */
        const loadSessionError = async (agentId, signal) => {
          let reference
          try {
            if (typeof agentId !== 'string' || agentId === '') return undefined
            if (signal !== undefined && signal !== null && signal.aborted === true) return undefined
            const sessions = ctx.get('sessions')
            if (sessions === null || sessions === undefined || typeof sessions.retain !== 'function') return undefined
            const address = typeof sessions.subagentAddress === 'function'
              ? sessions.subagentAddress(agentId)
              : undefined
            const retainOptions = { source: 'agent-team-viewer' }
            if (signal !== undefined && signal !== null) retainOptions.signal = signal
            reference = sessions.retain(address ?? agentId, retainOptions)
            const binding = reference?.binding
            const source = binding?.eventSource
            if (source === null || source === undefined || typeof source.getSnapshot !== 'function') return undefined
            let entries = source.getSnapshot()?.entries
            if (lastTurnEndOf(entries) === undefined) {
              await waitForSessionReady(reference, signal)
              if (signal !== undefined && signal !== null && signal.aborted === true) return undefined
              entries = source.getSnapshot()?.entries
            }
            const event = lastTurnEndOf(entries)
            const reason = event?.data?.reason
            if (reason === null || reason === undefined || reason.kind !== 'error') return undefined
            const failure = reason.error
            if (failure === null || typeof failure !== 'object') return undefined
            return {
              message: errorMessageOf(failure),
              code: typeof failure.code === 'string' && failure.code !== '' ? failure.code.toUpperCase() : undefined,
              at: typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : Date.now(),
            }
          } catch {
            // A missing service, an unopened session, a failed open or an abort
            // proves nothing about the turn, so the card stays unmarked.
            return undefined
          } finally {
            try {
              if (reference !== undefined && typeof reference.release === 'function') reference.release()
            } catch {
              // Releasing a reference that already ended is harmless.
            }
          }
        }

        /**
         * Subscribe to the live `api-session/error` push. The payload carries
         * the message only and has no replay, so a mount backfills what it
         * missed while this subscription keeps new failures current.
         * @param listener - called with `{ sessionId, message, at }`.
         * @returns the unsubscribe function; a no-op when the Remote is absent.
         */
        const subscribeSessionErrors = (listener) => {
          try {
            if (typeof listener !== 'function') return () => {}
            const remote = ctx.get('remote')
            if (remote === null || remote === undefined) return () => {}
            const subscribe = typeof remote.$on === 'function'
              ? remote.$on
              : (typeof remote.on === 'function' ? remote.on : undefined)
            if (typeof subscribe !== 'function') return () => {}
            const off = subscribe.call(remote, 'api-session/error', (sessionId, message) => {
              try {
                if (typeof sessionId !== 'string' || sessionId === '') return
                listener({
                  sessionId,
                  message: typeof message === 'string' ? message : String(message ?? ''),
                  at: Date.now(),
                })
              } catch {
                // One board listener must not break the shared Remote dispatcher.
              }
            })
            if (typeof off !== 'function') return () => {}
            return () => {
              try {
                off()
              } catch {
                // The Remote may already be gone with the page.
              }
            }
          } catch {
            // Forwarded events need an answering connection; the board still reads history.
            return () => {}
          }
        }

        /** The face the board body receives: reads, refreshes, costs, jobs and navigation. */        const services = {
          faceOf,
          refreshProjections,
          loadCosts,
          subscribeCosts,
          pluginLimit,
          listState,
          subscribeList,
          jobsSnapshot,
          watchJobs,
          subscribeJobs,
          openAgent,
          openFileLink,
          checkLocalPath,
          loadAgentReport,
          loadSessionError,
          subscribeSessionErrors,
          agentLabel,
        }

        // Waiting for the namespace is a soft dependency: the board renders
        // without cost-meter, and a board already mounted is woken when the
        // namespace appears or disappears.
        ctx.inject(['remote:costMeter'], (scope) => {
          notifyCostWaiters()
          scope.effect(() => () => { notifyCostWaiters() }, 'agent-team-viewer: cost service')
        })

        /** Open the board tab; a missing right sidebar must not break the click. */
        const openBoard = () => {
          try {
            const sidebar = ctx.get('sidebarRight')
            if (sidebar !== null && sidebar !== undefined && typeof sidebar.openTab === 'function') {
              sidebar.openTab(TAB_KIND)
            }
          } catch {
            // The button stays inert when the right sidebar is not mounted.
          }
        }

        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
          scope.effect(() => scope.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            priority: 'extension',
            keepMounted: true,
            title: () => t('tabTitle'),
            guide: [{
              id: 'open',
              order: 40,
              title: () => t('tabTitle'),
              description: () => t('readOnlyHint'),
              icon: KanbanArtwork,
            }],
          }), 'agent-team-viewer: tab type')

          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            locale: NS,
            inject: (sessionId) => ({ sessionId, services }),
          }, BoardTabView)), 'agent-team-viewer: board')

          // The chip's own title seat: `title()` is captured when the tab
          // opens, and only this registration follows a language change.
          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: TAB_ID,
            locale: NS,
          }, BoardTitle)), 'agent-team-viewer: tab title')
        })

        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: ACTION_ID,
          order: ACTION_ORDER,
          locale: NS,
          inject: () => ({ open: openBoard }),
        }, HeaderBoardAction))

        // The Settings page of the board. Its preferences are browser-local
        // view state, so the page writes localStorage and never the Host
        // settings document. The nav label is the plugin's literal name and
        // stays untranslated in every language; the page content is localized.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'agent-team-viewer',
          order: 80,
          label: () => 'Agent Team Viewer',
          locale: NS,
          inject: () => ({}),
        }, SettingsSection))

        // The same view settings page on the plugin's own page in Plugins.
        // The plug-in manager renders `plugins.bundle.config` between the
        // bundle's description and its rows, keyed by the package name; the
        // page supplies the `view` prop, which the settings page does not need.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          locale: NS,
          inject: () => ({}),
        }, SettingsSection))

        // The Settings navigation row carries the same mark as the board tab
        // instead of the settings shell's generic gear; the shared id pairs
        // this icon with the section above.
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'agent-team-viewer',
          locale: NS,
          inject: () => ({}),
        }, KanbanArtwork))

        // The task record keeps no timestamps, so the elapsed labels come from
        // the visible board watching its own tasks (see useTeamModel). There is
        // deliberately no page-wide watcher here: opening DSH must not scan the
        // tasks of every Session, and a board in a Session the user has not
        // selected must not do any work until that Session is shown.
      },
    }
