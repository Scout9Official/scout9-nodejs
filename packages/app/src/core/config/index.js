import { config } from 'dotenv';
import path from 'node:path';
import loadAgentConfig from './agents.js';
import loadEntitiesConfig from './entities.js';
import loadProjectConfig from './project.js';
import loadWorkflowsConfig from './workflow.js';
import { Scout9ProjectBuildConfigSchema } from '../../runtime/index.js';
import { ProgressLogger, simplifyError } from '../../utils/index.js';
import loadCommandsConfig from './commands.js';
import { logUserValidationError } from '../../report.js';


export function loadEnvConfig({cwd = process.cwd()} = {}) {
  config({path: path.resolve(cwd, '.env')});
}


/**
 * @param {{cwd: string; src: string; logger?: ProgressLogger; deploying?: boolean; cb?: (message: string) => void}} - build options
 * @returns {Promise<Scout9ProjectBuildConfig>}
 */
export async function loadConfig({
  cwd = process.cwd(), src = 'src', dest = '/tmp/project', deploying = false, logger = new ProgressLogger(), cb = (msg) => {
  }
} = {}) {
  // Load globals
  loadEnvConfig({cwd});

  const baseProjectConfig = await loadProjectConfig({cwd, src, logger, cb, deploying});
  const entitiesConfig = await loadEntitiesConfig({cwd, src, logger, cb, deploying});
  const agentsConfig = await loadAgentConfig({cwd, src, logger, cb, deploying, dest});
  const workflowsConfig = await loadWorkflowsConfig({cwd, src, logger, deploying, cb});
  const commandsConfig = await loadCommandsConfig({cwd, src, logger, deploying, cb});

  /**
   * @type {Scout9ProjectBuildConfig}
   */
  const projectConfig = {
    ...baseProjectConfig,
    entities: entitiesConfig,
    agents: agentsConfig,
    workflows: workflowsConfig,
    commands: commandsConfig
  };

  // Validate the config
  const result = Scout9ProjectBuildConfigSchema.safeParse(projectConfig);
  if (!result.success) {
    result.error.source = `${src}/index.js`;
    throw logUserValidationError(result.error, `${src}/index.js`);
  }

  return projectConfig;
}
