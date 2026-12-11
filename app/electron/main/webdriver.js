import {randomUUID} from 'node:crypto';

import {AppiumProtocol, WebDriverProtocol} from '@wdio/protocols';
import {ipcMain} from 'electron';
import ky from 'ky';
import webdriver from 'webdriver';

import {BROWSER_PROPERTIES} from '../../common/renderer/constants/webdriver.js';

const protocolCommands = new Set(
  [WebDriverProtocol, AppiumProtocol].flatMap((protocol) =>
    Object.values(protocol).flatMap((methods) => Object.values(methods).map(({command}) => command)),
  ),
);
protocolCommands.delete('newSession');

export function setupWebDriverIPC() {
  const sessions = new WeakMap();

  function register(sender, client) {
    let clients = sessions.get(sender);
    if (!clients) {
      clients = new Map();
      sessions.set(sender, clients);
    }
    const id = randomUUID();
    clients.set(id, client);
    // WebDriver options include callbacks and transport internals that cannot cross IPC.
    const properties = Object.fromEntries(
      BROWSER_PROPERTIES.filter((key) => key !== 'options').map((key) => [key, client[key]]),
    );
    return {id, properties, commands: client.commandList.filter((command) => protocolCommands.has(command))};
  }

  ipcMain.handle('webdriver:start', async ({sender}, options) => register(sender, await webdriver.newSession(options)));
  ipcMain.handle('webdriver:attach', ({sender}, options) => register(sender, webdriver.attachToSession(options)));
  ipcMain.handle('webdriver:session-info', async (_event, {url, headers, timeout}) => {
    return await ky(url, {headers, timeout}).json();
  });
  ipcMain.handle('webdriver:command', async ({sender}, id, command, args) => {
    const clients = sessions.get(sender);
    const client = clients?.get(id);
    if (!client || !protocolCommands.has(command) || !client.commandList.includes(command)) {
      throw new Error(`WebDriver command '${command}' is unavailable for this session.`);
    }
    try {
      return {value: await client[command](...args)};
    } catch (err) {
      return {error: err.message};
    } finally {
      if (command === 'deleteSession') {
        clients.delete(id);
      }
    }
  });
}
