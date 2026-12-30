/**
 * @module index
 */

import * as core from '@actions/core';
import { spawn } from 'node:child_process';
import { XMLParser } from 'fast-xml-parser';
import { dirname, resolve } from 'node:path';
import { mkdir, readdir, stat } from 'node:fs/promises';

type Locale = {
  checkout: string;
  update: string;
  commit: string;
  invalidCommand: string;
  missingInput: string;
  svnNotFound: string;
  commandFailed: string;
  emptyTarget: string;
  repositoryMismatch: string;
};

type SvnOptions = {
  password: string;
  globalArgs: string[];
};

class SvnError extends Error {
  constructor(message: string) {
    super(message);
  }
}

const locales: Record<string, Locale> = {
  en: {
    checkout: 'Checking out SVN repository: {repository}',
    update: 'Updating SVN working copy: {workspace}',
    commit: 'Committing SVN working copy: {workspace}',
    invalidCommand: 'Unsupported SVN command: {command}',
    missingInput: 'Input required: {name}',
    svnNotFound: 'SVN client was not found. Make sure svn is installed and available in PATH.',
    commandFailed: 'SVN command failed with exit code {code}.',
    emptyTarget: 'The target path is not an SVN working copy and is not empty: {workspace}',
    repositoryMismatch: 'The target working copy does not match the specified SVN repository URL: {workspace}'
  },
  'zh-CN': {
    checkout: '正在检出 SVN 仓库：{repository}',
    update: '正在更新 SVN 工作副本：{workspace}',
    commit: '正在提交 SVN 工作副本：{workspace}',
    invalidCommand: '不支持的 SVN 命令：{command}',
    missingInput: '缺少必填参数：{name}',
    svnNotFound: '未找到 SVN 客户端，请确保已安装 svn 并且位于 PATH 中。',
    commandFailed: 'SVN 命令执行失败，退出码：{code}。',
    emptyTarget: '目标路径不是 SVN 工作副本，且目录非空：{workspace}',
    repositoryMismatch: '目标工作副本与指定的 SVN 仓库地址不匹配：{workspace}'
  }
};

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  trimValues: false
});

type XmlObject = Record<string, unknown>;

function isXmlObject(value: unknown): value is XmlObject {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function getXmlObject(value: unknown): XmlObject | undefined {
  if (Array.isArray(value)) {
    return isXmlObject(value[0]) ? value[0] : undefined;
  }

  return isXmlObject(value) ? value : undefined;
}

function getXmlObjects(value: unknown): XmlObject[] {
  const values = Array.isArray(value) ? value : [value];

  return values.filter(isXmlObject);
}

function getXmlString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseXml(xml: string): XmlObject {
  const result: unknown = xmlParser.parse(xml);

  if (!isXmlObject(result)) {
    throw new Error('Invalid XML output from SVN.');
  }

  return result;
}

async function getInfo(options: SvnOptions, pathOrUrl: string): Promise<XmlObject> {
  const xml = await runSvn(options, ['info', '--xml', '--', pathOrUrl], true);
  const info = getXmlObject(parseXml(xml).info);
  const entry = getXmlObject(info?.entry);

  if (!entry) {
    throw new Error('Invalid SVN info XML.');
  }

  return entry;
}

let locale = locales.en;

function translate(key: keyof Locale, values: Record<string, string> = {}): string {
  const message = locale[key];

  return message.replace(/\{(\w+)\}/g, (_, name: string) => {
    return values[name] ?? `{${name}}`;
  });
}

function getLanguage(): string {
  const language = getInput('language') || 'en';

  if (/^zh(?:-cn)?$/i.test(language)) {
    return 'zh-CN';
  }

  if (/^en$/i.test(language)) {
    return 'en';
  }

  core.warning(`Unsupported language "${language}", falling back to en.`);

  return 'en';
}

function getInput(name: string, required = false, trimWhitespace = true): string {
  const input = core.getInput(name, { required: false, trimWhitespace });

  if (required && !input.trim()) {
    throw new Error(translate('missingInput', { name }));
  }

  return input;
}

function runSvn(options: SvnOptions, commandArgs: string[], quiet = false): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';

    const child = spawn('svn', [...options.globalArgs, ...commandArgs], {
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (data: string) => {
      stdout += data;

      if (!quiet) {
        process.stdout.write(data);
      }
    });

    child.stderr.on('data', (data: string) => {
      stderr += data;

      if (!quiet) {
        process.stderr.write(data);
      }
    });

    child.stdin.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') {
        child.kill();
        reject(error);
      }
    });

    child.stdin.end(`${options.password}\n`);

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        reject(new Error(translate('svnNotFound')));
      } else {
        reject(error);
      }
    });

    child.once('close', code => {
      if (code === 0) {
        resolve(stdout);
      } else {
        const message =
          quiet && stderr.trim()
            ? stderr.trim()
            : translate('commandFailed', {
                code: `${code}`
              });

        reject(new SvnError(message));
      }
    });
  });
}

function getSvnOptions(): SvnOptions {
  const username = getInput('username', true);
  const password = getInput('password', true, false);
  const certificateFailures = getInput('trustServerCertificate');

  core.setSecret(password);

  return {
    globalArgs: [
      '--no-auth-cache',
      '--non-interactive',
      '--username',
      username,
      '--password-from-stdin',
      ...(certificateFailures ? [`--trust-server-cert-failures=${certificateFailures}`] : [])
    ],
    password
  };
}

async function getRepositoryInfo(options: SvnOptions, pathOrUrl: string): Promise<{ url: string; uuid: string }> {
  const entry = await getInfo(options, pathOrUrl);
  const repository = getXmlObject(entry.repository);
  const url = getXmlString(entry.url).replace(/\/+$/, '');
  const uuid = getXmlString(repository?.uuid);

  if (!url || !uuid) {
    throw new Error('Invalid SVN repository info XML.');
  }

  return { url, uuid };
}

async function getOutputs(options: SvnOptions, workspace: string, revision?: string): Promise<void> {
  if (!revision) {
    const entry = await getInfo(options, workspace);
    revision = getXmlString(entry['@revision']);
  }
  const log = await runSvn(options, ['log', '--xml', '--revision', revision, '--limit', '1', '--', workspace], true);
  const logEntries = getXmlObject(parseXml(log).log);
  const logEntry = getXmlObject(logEntries?.logentry);
  const message = getXmlString(logEntry?.msg);

  core.setOutput('revision', revision);
  core.setOutput('message', message);
}

async function checkout(options: SvnOptions, repository: string, workspace: string, revision: string): Promise<void> {
  let workspaceInfo: XmlObject | undefined;

  try {
    workspaceInfo = await getInfo(options, workspace);
  } catch (error) {
    if (error instanceof SvnError && /\\bE155010:/.test(error.message)) {
      let parent = dirname(workspace);
      let parentInfo: XmlObject | undefined;

      while (!parentInfo) {
        try {
          await stat(parent);
          parentInfo = await getInfo(options, parent);
        } catch (parentError) {
          if (parentError instanceof Error && 'code' in parentError && parentError.code === 'ENOENT') {
            const nextParent = dirname(parent);

            if (nextParent === parent) {
              throw error;
            }

            parent = nextParent;
          } else if (parentError instanceof SvnError && /\\bE155007:/.test(parentError.message)) {
            const nextParent = dirname(parent);

            if (nextParent === parent) {
              break;
            }

            parent = nextParent;
          } else {
            throw parentError;
          }
        }
      }

      if (parentInfo && getXmlObject(parentInfo['wc-info'])) {
        throw error;
      }
    } else if (!(error instanceof SvnError) || !/\\bE155007:/.test(error.message)) {
      throw error;
    }
  }

  if (workspaceInfo && getXmlObject(workspaceInfo['wc-info'])) {
    const [workspaceRepository, repositoryInfo] = await Promise.all([
      getRepositoryInfo(options, workspace),
      getRepositoryInfo(options, repository)
    ]);

    if (workspaceRepository.uuid !== repositoryInfo.uuid || workspaceRepository.url !== repositoryInfo.url) {
      throw new Error(translate('repositoryMismatch', { workspace }));
    }

    core.info(translate('update', { workspace }));

    await runSvn(options, ['update', ...(revision ? ['--revision', revision] : []), workspace]);
  } else {
    try {
      const workspaceStats = await stat(workspace);

      if (!workspaceStats.isDirectory() || (await readdir(workspace)).length > 0) {
        throw new Error(translate('emptyTarget', { workspace }));
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
    }

    await mkdir(dirname(workspace), { recursive: true });

    core.info(translate('checkout', { repository }));

    await runSvn(options, ['checkout', ...(revision ? ['--revision', revision] : []), repository, workspace]);
  }
}

async function removeMissingFiles(options: SvnOptions, workspace: string): Promise<void> {
  const status = await runSvn(options, ['status', '--quiet', '--xml', '--', workspace], true);
  const statusXml = getXmlObject(parseXml(status).status);
  const targets = getXmlObjects(statusXml?.target);
  const entries = targets.flatMap(item => getXmlObjects(getXmlObject(item)?.entry));
  const missing = entries.filter(entry => {
    const wcStatus = getXmlObject(entry['wc-status']);

    return wcStatus?.['@item'] === 'missing';
  });

  for (const entry of missing) {
    const path = getXmlString(entry['@path']);

    if (path) {
      await runSvn(options, ['delete', '--force', '--', resolve(path)]);
    }
  }
}

async function commit(options: SvnOptions, workspace: string, message: string): Promise<string | undefined> {
  core.info(translate('commit', { workspace }));

  await removeMissingFiles(options, workspace);
  await runSvn(options, ['add', '--force', workspace]);

  const output = await runSvn(options, ['commit', '--message', message, workspace]);

  return /Committed revision (\\d+)\\./.exec(output)?.[1];
}

async function main(): Promise<void> {
  locale = locales[getLanguage()];

  const command = getInput('command', true);

  if (command !== 'checkout' && command !== 'commit') {
    throw new Error(translate('invalidCommand', { command }));
  }

  const workspace = resolve(getInput('workspace', true));

  if (command === 'checkout') {
    const repository = getInput('repository', true);
    const revision = getInput('revision');
    const options = getSvnOptions();

    await checkout(options, repository, workspace, revision);
    await getOutputs(options, workspace);
  } else {
    const message = getInput('message', true, false);
    const options = getSvnOptions();

    const revision = await commit(options, workspace, message);

    await getOutputs(options, workspace, revision);
  }
}

main().catch((error: unknown) => {
  core.setFailed(error instanceof Error ? error.message : `${error}`);
});
