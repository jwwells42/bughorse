<script lang="ts">
  import { goto } from '$app/navigation';
  import { browser } from '$app/environment';

  let playerName = $state('');
  let roomCode = $state('');
  let roomPassword = $state('');

  // Create room settings
  let timeMinutes = $state(10);
  let createPassword = $state('');
  let showCreate = $state(false);
  let showJoin = $state(false);
  let showImport = $state(false);
  let showRules = $state(false);
  let bpgnText = $state('');
  let importError = $state('');

  function createRoom() {
    const params = new URLSearchParams({
      name: playerName || 'Anon',
      time: String(timeMinutes),
      action: 'create',
    });
    if (createPassword) params.set('pwd', createPassword);
    goto(`/room?${params}`);
  }

  function joinRoom() {
    if (!roomCode.trim()) return;
    const params = new URLSearchParams({
      name: playerName || 'Anon',
      code: roomCode.trim().toUpperCase(),
      action: 'join',
    });
    if (roomPassword) params.set('pwd', roomPassword);
    goto(`/room?${params}`);
  }

  async function handleImportBPGN() {
    if (!bpgnText.trim()) return;
    importError = '';
    const { importBPGN } = await import('bughouse-core');
    const result = importBPGN(bpgnText);
    if ('error' in result) {
      importError = result.error;
      return;
    }
    if (browser) {
      sessionStorage.setItem('analysisData', JSON.stringify(result));
      window.open('/analysis', '_blank');
    }
  }

  function handleBPGNFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      bpgnText = reader.result as string;
    };
    reader.readAsText(file);
  }
</script>

<main>
  <div class="hero">
    <h1>Bughorse</h1>
    <p class="subtitle">4-player team chess. Two boards. Pieces pass.</p>
  </div>

  <div class="lobby">
    <div class="name-input">
      <label for="name">Your name</label>
      <input id="name" bind:value={playerName} placeholder="Anonymous" maxlength="20" />
    </div>

    <div class="actions">
      <button class="btn btn-primary" onclick={() => { showCreate = true; showJoin = false; }}>
        Create Room
      </button>
      <button class="btn btn-secondary" onclick={() => { showJoin = true; showCreate = false; }}>
        Join Room
      </button>
    </div>

    {#if showCreate}
      <div class="panel">
        <h2>Create a Room</h2>
        <div class="form-row">
          <label for="time">Time per side: {timeMinutes} min</label>
          <input id="time" type="range" min="1" max="30" bind:value={timeMinutes} />
        </div>
        <div class="form-row">
          <label for="create-pwd">Password (optional)</label>
          <input id="create-pwd" bind:value={createPassword} type="password" placeholder="Leave blank for open room" />
        </div>
        <button class="btn btn-primary" onclick={createRoom}>Create</button>
      </div>
    {/if}

    {#if showJoin}
      <div class="panel">
        <h2>Join a Room</h2>
        <div class="form-row">
          <label for="code">Room Code</label>
          <input
            id="code"
            bind:value={roomCode}
            placeholder="e.g. KNIGHT7"
            maxlength="10"
            style="text-transform: uppercase;"
          />
        </div>
        <div class="form-row">
          <label for="join-pwd">Password (if required)</label>
          <input id="join-pwd" bind:value={roomPassword} type="password" />
        </div>
        <button class="btn btn-primary" onclick={joinRoom}>Join</button>
      </div>
    {/if}

    <div class="links">
      <button
        class="btn btn-link"
        onclick={() => { showImport = !showImport; showRules = false; showCreate = false; showJoin = false; }}
      >Import BPGN</button>
      <button
        class="btn btn-link"
        onclick={() => { showRules = !showRules; showImport = false; showCreate = false; showJoin = false; }}
      >Rules</button>
      <a class="btn btn-link" href="/analysis?sample">Sample Game</a>
    </div>

    {#if showImport}
      <div class="panel">
        <h2>Import BPGN</h2>
        <div class="form-row">
          <label for="bpgn-file">Upload .bpgn file</label>
          <input id="bpgn-file" type="file" accept=".bpgn,.pgn,.txt" onchange={handleBPGNFile} />
        </div>
        <div class="form-row">
          <label for="bpgn-text">Or paste BPGN text</label>
          <textarea id="bpgn-text" bind:value={bpgnText} rows="8" placeholder="[WhiteA &quot;...&quot;]&#10;[BlackA &quot;...&quot;]&#10;..."></textarea>
        </div>
        {#if importError}
          <p class="error">{importError}</p>
        {/if}
        <button class="btn btn-primary" onclick={handleImportBPGN}>Analyze</button>
      </div>
    {/if}

    {#if showRules}
      <div class="panel rules">
        <h2>Rules</h2>
        <p>Bughouse is a 4-player chess variant played on two boards with two teams of two.</p>
        <h3>Teams</h3>
        <p>Team 1 is White on Board A and Black on Board B. Team 2 is the reverse. You and your partner always play opposite colors.</p>
        <h3>Captures become drops</h3>
        <p>When you capture a piece, it goes to your partner's reserve. On their turn, instead of moving a piece on the board, they can drop it onto any empty square.</p>
        <h3>Drop restrictions</h3>
        <ul>
          <li>Pawns cannot be dropped on the 1st or 8th rank.</li>
          <li>Pieces may be dropped to give check or checkmate.</li>
          <li>You can only drop pieces from your reserve on your turn.</li>
        </ul>
        <h3>Promoted pieces revert</h3>
        <p>If a promoted piece is captured, it returns to the partner's reserve as a pawn, not as the promoted piece. Promoted pieces on the board are marked with a small pawn icon as a reminder.</p>
        <h3>Stalemate</h3>
        <p>Stalemate does not end the game. The stalemated player's clock keeps running. They must wait until their partner captures a piece they can drop to break the stalemate, or their clock runs out.</p>
        <h3>Checkmate</h3>
        <p>Checkmate on either board wins the game for that team. A check that could be blocked by dropping a piece is never checkmate, even if the player's reserve is empty — their partner might capture a piece for them. Only contact checks (adjacent pieces) and knight checks can deliver true checkmate.</p>
        <h3>Winning</h3>
        <p>Checkmate or timeout on either board wins the game for that team. There are no draws.</p>
        <h3>Time control</h3>
        <p>Each player has their own clock. No increment. If your clock hits zero, your team loses.</p>
        <h3>Resignation</h3>
        <p>Both teammates must agree to resign. If your partner has disconnected, you can resign alone.</p>
        <h3>Communication</h3>
        <p>Team communication is essential in bughouse ("I need a knight!", "Don't take that bishop!"). This site does not include chat — coordinate with your partner using voice chat or another app.</p>
        <h3>Premove</h3>
        <p>You can set a premove by clicking or dragging a piece while it's your opponent's turn. Your move will execute instantly when it becomes your turn. If the premove is illegal (e.g., the piece was captured), it is silently cancelled. You can also pre-drop reserve pieces the same way.</p>
        <p class="rules-ref">Based on American bughouse rules.</p>
        <blockquote class="polgar-quote">"If your children want to play bughouse for fun, it is OK. But just remember that it is not chess and it has no positive value for chess. In fact, I absolutely recommend no bughouse during a tournament." — Susan Polgar</blockquote>
      </div>
    {/if}
  </div>

  <footer class="site-footer">
    <span>AGPL-3.0</span>
    <span>&middot;</span>
    <a href="https://github.com/jwwells42/bughorse" target="_blank" rel="noopener">Source</a>
  </footer>
</main>

<style>
  main {
    max-width: 480px;
    margin: 0 auto;
    padding: 40px 20px;
  }

  .hero {
    text-align: center;
    margin-bottom: 40px;
  }

  .hero h1 {
    font-size: 3rem;
    font-weight: 800;
    letter-spacing: -0.02em;
  }

  .subtitle {
    color: var(--text-muted);
    font-size: 1.1rem;
    margin-top: 8px;
  }

  .lobby {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .name-input {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .name-input label {
    font-size: 0.85rem;
    color: var(--text-muted);
  }

  .actions {
    display: flex;
    gap: 12px;
  }

  .actions .btn {
    flex: 1;
  }

  .panel {
    background: var(--surface);
    border-radius: 12px;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .panel h2 {
    font-size: 1.2rem;
    margin: 0;
  }

  .form-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .form-row label {
    font-size: 0.85rem;
    color: var(--text-muted);
  }

  input[type='range'] {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 6px;
    border-radius: 3px;
    background: var(--surface-2, #2a2a4a);
    outline: none;
  }

  input[type='range']::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--accent, #e94560);
    cursor: pointer;
  }

  input[type='range']::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--accent, #e94560);
    border: none;
    cursor: pointer;
  }

  .links {
    display: flex;
    gap: 16px;
    justify-content: center;
  }

  .btn-link {
    background: none;
    border: none;
    color: var(--text-muted);
    cursor: pointer;
    font-size: 0.9rem;
    text-decoration: underline;
    padding: 0;
  }

  .btn-link:hover {
    color: var(--text, #eee);
  }

  .rules h3 {
    font-size: 0.95rem;
    margin: 12px 0 4px;
  }

  .rules p, .rules li {
    font-size: 0.85rem;
    color: var(--text-muted);
    line-height: 1.5;
    margin: 0;
  }

  .rules ul {
    margin: 4px 0;
    padding-left: 20px;
  }

  .rules-ref {
    margin-top: 16px;
    font-size: 0.8rem;
  }

  .polgar-quote {
    margin: 16px 0 0;
    padding: 10px 14px;
    border-left: 3px solid var(--text-muted, #888);
    font-style: italic;
    font-size: 0.8rem;
    color: var(--text-muted, #888);
    line-height: 1.5;
  }

  textarea {
    width: 100%;
    resize: vertical;
    font-family: monospace;
    font-size: 0.8rem;
    background: var(--surface-2, #2a2a4a);
    color: var(--text, #eee);
    border: 1px solid var(--surface-2, #2a2a4a);
    border-radius: 6px;
    padding: 8px;
  }

  .error {
    color: #e94560;
    font-size: 0.85rem;
    margin: 0;
  }

  .site-footer {
    display: flex;
    justify-content: center;
    gap: 8px;
    margin-top: 40px;
    font-size: 0.75rem;
    color: var(--text-muted, #888);
  }

  .site-footer a {
    color: var(--text-muted, #888);
    text-decoration: underline;
  }

  .site-footer a:hover {
    color: var(--text, #eee);
  }
</style>
