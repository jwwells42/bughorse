import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import type { Plugin, ViteDevServer } from 'vite';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';

function webSocketPlugin(): Plugin {
	return {
		name: 'bughouse-ws',
		configureServer(server: ViteDevServer) {
			if (!server.httpServer) return;

			const wss = new WebSocketServer({ noServer: true });

			// Handle upgrade manually to avoid conflicting with Vite's HMR WebSocket
			server.httpServer.on('upgrade', (req, socket, head) => {
				if (req.url === '/ws') {
					wss.handleUpgrade(req, socket, head, (ws) => {
						wss.emit('connection', ws, req);
					});
				}
				// Don't handle other upgrade requests — let Vite HMR handle them
			});

			// Clear cached module when files change so new connections get fresh code
			let gameModule: any = null;
			server.watcher.on('change', (path) => {
				if (path.includes('/lib/server/') || path.includes('bughouse-core')) {
					gameModule = null;
				}
			});

			const loadGameModule = async () => {
				if (gameModule) return gameModule;
				gameModule = await server.ssrLoadModule('/src/lib/server/ws-handler.ts');
				return gameModule;
			};

			wss.on('connection', async (ws) => {
				// Buffer messages that arrive while the module is still loading
				const buffered: any[] = [];
				const earlyListener = (data: any) => buffered.push(data);
				ws.on('message', earlyListener);

				try {
					const mod = await loadGameModule();
					ws.removeListener('message', earlyListener);
					mod.handleConnection(ws);
					// Replay any messages that arrived during loading
					for (const msg of buffered) {
						ws.emit('message', msg);
					}
				} catch (err) {
					console.error('Failed to load game module:', err);
					ws.close();
				}
			});

			console.log('WebSocket server ready at /ws');
		},
	};
}

export default defineConfig({
	plugins: [sveltekit(), webSocketPlugin()],
	server: {
		allowedHosts: ['.trycloudflare.com'],
	},
});
