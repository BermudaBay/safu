import { createApp, loadConfig } from './app.ts';

const config = loadConfig();
const server = createApp(config);
server.listen(config.port, () => console.log(`safu backend on :${config.port}, chains ${[...config.chains.keys()].join(',')}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
