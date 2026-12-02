import { Configuration, Scout9Api } from '@scout9/admin';
import { grey, italic, bgWhite, black } from 'kleur/colors';
import { createMockConversation, createMockWorkflowEvent } from './mocks.js';
import { loadConfig } from '../core/config/index.js';
import { requestOptions, safeHttpError } from '../core/cli-api.js';
import { loadCliCredential } from '../core/cli-login.js';
import { requireProjectFile, simplifyError } from '../utils/index.js';
import { globSync } from 'glob';

import { Spirits, createPublicBatchTransformer, invokeWorkflow } from './spirits.js';
import { resolve } from 'node:path';
import { WorkflowEventSchema, RuntimeWorkflowResponseSchema, toPublicMessage } from '../runtime/index.js';

/**
 * Testing tool kit, used to handle Scout9 operations such as parsing, workflow, and generating responses
 */
export class Scout9Test {

  /**
   * @type {import('@scout9/app').Customer}
   */
  customer;

  /**
   * @type {import('@scout9/app').Persona}
   */
  persona;

  /**
   * @type {import('@scout9/app').RuntimeConversation}
   */
  conversation;

  /**
   * @type {import('@scout9/app').RuntimeMessage[]}
   */
  messages;

  /**
   * @type {import('@scout9/app').ConversationContext}
   */
  context;

  #project = null;
  #app = null;
  #command = null;
  #api = null;
  #apiNeedsCredential = false;
  #cwd;
  #src;
  #mode;
  #loaded;
  #personaId;
  #defaultLog;


  /**
   * Mimics a customer message to your app (useful for testing)
   * @param props - the Scout9Test properties
   * @param {import('@scout9/app').Customer | undefined} [props.customer] - customer to use
   * @param {any | undefined} [props.context] - prior conversation context
   * @param {string | undefined} [props.persona] id to use
   * @param {import('@scout9/app').RuntimeConversation | undefined} [props.conversation] - existing conversation
   * @param {string | undefined} [props.cwd]
   * @param {string | undefined} [props.src]
   * @param {string | undefined} [props.mode]
   * @param {import('@scout9/admin').Scout9Api} [props.api]
   * @param {import('@scout9/app').RuntimeWorkflowFunction} [props.app]
   * @param {import('@scout9/app').Scout9ProjectBuildConfig} [props.project]
   */
  constructor(
    {
      persona,
      customer,
      context,
      conversation = createMockConversation(),
      cwd = process.cwd(),
      src = 'src',
      mode = 'production',
      api,
      app,
      project,
      log = false
    } = {
      cwd: process.cwd(),
      src: 'src',
      mode: 'production'
    }
  ) {
    this.messages = [];
    this.#cwd = cwd;
    this.#src = src;
    this.#mode = mode;
    this.context = {...(context || {}), __no_cache: true};
    this.conversation = conversation;
    if (api) {
      this.#api = api;
    }
    if (app) {
      this.#app = app;
    }
    if (project) {
      this.#project = project;
    }
    if (!customer) {
      customer = {
        id: 'mock_customer_' + Math.random().toString(36).slice(2, 11),
        name: 'Mock Customer',
        firstName: 'Mock',
        lastName: 'Customer'
      };
      this.conversation.$customer = customer.id;
    } else {
      this.conversation.$customer = customer.id;
    }
    this.customer = customer;
    this.context.customer = customer;
    this.#personaId = persona;
    this.#defaultLog = !!log;
  }

  /**
   * Loads the test environment
   * @param {boolean} [override] - defaults to false, if true, it will override the current loaded state such as the scout9 api, workflow function, and project config
   * @returns {Promise<void>}
   */
  async load(override = false) {

    // Load app (if not already loaded or override true)
    if (override || !this.#app) {
      this.#app = await this.#loadApp();
    }

    // Load app configuration (if not already loaded or override true)
    if (override || !this.#project) {
      this.#project = await loadConfig({cwd: this.#cwd, src: this.#src, mode: this.#mode});
    }

    if (override || !this.#api) {
      this.#api = new Scout9Api(new Configuration());
      this.#apiNeedsCredential = true;
    }

    if (!this.#personaId) {
      this.#personaId = (this.#project.persona || this.#project.agents)?.[0]?.id;
      if (!this.#personaId) {
        throw new Error(`No persona found in config, please specify a persona id`);
      }
    }
    this.conversation.$agent = this.#personaId;
    this.persona = (this.#project.persona || this.#project.agents).find(p => p.id === this.#personaId);
    if (!this.persona) {
      throw new Error(`Could not find persona with id: ${this.#personaId}`);
    }
    this.context.agent = this.persona;
    this.#loaded = true;
  }

  /**
   * Teardown the test environment
   */
  teardown() {
    this.#loaded = false;
    this.#api = null;
    this.#project = null;
    this.#app = null;
  }

  async #request(action) {
    if (!this.#apiNeedsCredential) return action(undefined).then(response => response.data);
    const options = await requestOptions(await loadCliCredential());
    return action(options).then(response => response.data).catch(error => { throw safeHttpError(error, 'Local test request'); });
  }

  /**
   * Send a message as a customer to your app
   * @param {string} message - message to send
   * @param {import('@scout9/app/spirits').StatusCallback | boolean} [progress] - progress callback, if true, will log progress, can override with your own callback. If not provided, no logs will be added.
   * @returns {Promise<import('@scout9/app/spirits').ConversationEvent>}
   */
  async send(message, progress = this.#defaultLog) {

    if (!this.#loaded) {
      await this.load();
    }

    // Check if it's a command
    const target = message.toLowerCase().trim();
    const commandToSwitchTo = this.#project.commands.find(command => {
      return command.entity === target;
    });
    if (commandToSwitchTo) {
      this.#command = await this.#loadCommand(commandToSwitchTo.entity);
      Object.assign(this.context, {__command: commandToSwitchTo.entity});
    }

    const defaultProgressLogger = (message, level = 'info', type = '') => {
      const typeStdout = type ? italic(bgWhite(' ' + black(type) + ' ')) : '';
      const messageStdout = grey(message);
      (console.hasOwnProperty(level) ? console[level] : console.log)(`\t${typeStdout ? typeStdout + ' ' : ''}${messageStdout}`);
    };

    // If custom logger provided, use it, otherwise use default logger
    let progressInput = typeof progress === 'function' ? progress : defaultProgressLogger;

    // If progress turned off, use a no-op function
    if (typeof progress === 'boolean') {
      if (!!progress) {
        progressInput = defaultProgressLogger; // use default logger
      } else {
        progressInput = () => {
        }; // use no-op
      }
    }

    /**
     * @type {import('@scout9/app').RuntimeMessage}
     * If we are switching to a command instance, we would want the first message to be system invoke
     */
    const _message = {
      id: 'user_mock_' + Math.random().toString(36).slice(2, 11),
      role: commandToSwitchTo ? 'system' : 'customer',
      content: commandToSwitchTo ? `Start by gathering/asking the user for relevant "${commandToSwitchTo.entity}" parameters` : message,
      time: new Date().toISOString()
    };
    this.messages.push(_message);
    const result = await Spirits.customer({
      customer: this.customer,
      config: this.#project,
      parser: async (_msg, _lng) => {
        // @TODO can't do this for HUGE data sets
        const detectableEntities = this.#project.entities.filter(e => e.training?.length > 0 && e.definitions?.length > 0);
        return this.#request(options => this.#api.parse({
          message: _msg,
          language: _lng,
          entities: detectableEntities
        }, options));
      },
      contextualizer: request => this.#request(options => this.#api.contextualize(request, options)),
      transformer: createPublicBatchTransformer(request => this.#request(options => this.#api.transform(request, options))),
      workflow: async (event) => {
        const response = await invokeWorkflow(WorkflowEventSchema.parse(event), this.#command || this.#app);
        try {
          return RuntimeWorkflowResponseSchema.parse(response);
        } catch (e) {
          throw simplifyError(e, 'PMT runtime error');
        }
      },
      generator: (request) => {
        return this.#request(options => this.#api.generate(request, undefined, options));
      },
      idGenerator: (prefix) => prefix + '_' + Math.random().toString(36).slice(2, 11),
      progress: progressInput,
      message: _message,
      context: this.context,
      messages: this.messages,
      conversation: this.conversation
    });

    this.context = result.context.after;
    this.messages = result.messages.after;
    this.conversation = result.conversation.after;

    if (!!result.conversation.forward) {
      // @TODO migrate this
      if (typeof result.conversation.forward === 'string') {
        this.conversation.forwardedTo = result.conversation.forward;
      } else if (result.conversation.forward === true) {
        this.conversation.forwardedTo = this.persona.forwardPhone || this.persona.forwardEmail || 'No Forward';
      } else if (!!result.conversation.forward?.to) {
        this.conversation.forwardedTo = result.conversation.forward.to;
      } else {
        console.error(`Invalid forward result`, result.conversation.forward);
        this.conversation.forwardedTo = 'Invalid Forward';
      }
      this.conversation.forwarded = new Date().toISOString();
      this.conversation.forwardNote = result.conversation.forwardNote || '';
      this.conversation.locked = true;
      this.conversation.lockedReason = result.conversation.forwardNote ?? ('Forwarded to ' + this.conversation.forwardedTo);
    }

    if (!result.messages.after.find(m => m.id === result.message.after.id)) {
      console.error(`Message not found in result.messages.after`, result.message.after.id);
    }

    return result;
  }

  /**
   * Parse user message
   * @param {string} message - message string to parse
   * @param {string} [language] - language to parse in, defaults to "en" for english
   * @returns {Promise<import('@scout9/admin').ParseResponse>}
   */
  async parse(message, language = 'en') {
    if (!this.#project) {
      throw new Error(`Config is not defined`);
    }
    return this.#request(options => this.#api.parse({
      message,
      language,
      entities: this.#project.entities
    }, options));
  }

  /**
   * Runs your local app workflow
   * @param {string} message - the message to run through the workflow
   * @param {Omit<Partial<import('@scout9/app').WorkflowEvent>, 'message'> | undefined} [event] - additional event data
   * @returns {Promise<import('@scout9/app').RuntimeWorkflowResponse>}
   */
  async workflow(message, event = {}) {
    if (!this.#app) {
      throw new Error(`Workflow function is not loaded or found - make sure to run ".load()" before calling ".workflow()"`);
    }
    if (event.hasOwnProperty('message')) {
      console.warn(`WARNING: inserting a "event.message" will overwrite your "message" argument`);
    }
    const workflowEvent = WorkflowEventSchema.parse({
      ...createMockWorkflowEvent(message),
      ...event
    });
    return RuntimeWorkflowResponseSchema.parse(await invokeWorkflow(workflowEvent, this.#app));
  }

  /**
   * Generate a response to the user from the given or registered persona's voice in relation to the current conversation's context.
   * @param {Object} [input] - Generation input, defaults to test registered data such as existing messages, context, and persona information.
   * @param {string} [input.personaId] - Persona ID to use, defaults to test registered persona id.
   * @param {Partial<import('@scout9/admin').ConversationCreateRequest>} [input.conversation] - Legacy option: only $customer maps to the public generation request; other Conversation fields are not sent.
   * @param {import('@scout9/app').RuntimeMessage[]} [input.messages] - Message overrides, defaults to test registered message data.
   * @param {any} [input.context] - Context overrides, defaults to test registered context data.
   * @param {string[]} [input.actions] - Explicit eligible Action references; defaults to none.
   * @returns {Promise<import('@scout9/admin').GenerateResponse>}
   */
  async generate({personaId = this.#personaId, conversation = {}, messages = this.messages, context = this.context, actions = []} = {}) {
    if (!this.#api) {
      throw new Error(`Scout9 API is not loaded or found - make sure to run ".load()" before calling ".generate()"`);
    }
    if (!this.#project) {
      throw new Error(`Config is not defined - make sure to run ".load()" before calling ".generate()"`);
    }
    const persona = (this.#project.persona || this.#project.agents).find(p => p.id === personaId);
    if (!persona) {
      throw new Error(`Could not find persona with id: ${personaId}`);
    }
    return this.#request(options => this.#api.generate({
      customerIdOrPhoneOrEmail: conversation.$customer ?? this.customer.id,
      messages: messages.map(toPublicMessage),
      context,
      persona,
      llm: this.#project.llm,
      pmt: this.#project.pmt,
      actions: [...new Set(actions)]
    }, undefined, options));
  }

  /**
   * @param {Partial<import('@scout9/app').ConversationContext>} ctx
   */
  set context(ctx) {
    this.context = {
      ...this.context,
      ...ctx
    };
  }

  async #loadApp() {
    const paths = globSync(`${this.#src}/app.{ts,cjs,mjs,js}`, {cwd: this.#cwd, absolute: true});
    if (paths.length === 0) {
      throw new Error(`Missing main project entry file ${this.#src}/app.{js|ts|cjs|mjs}`);
    } else if (paths.length > 1) {
      throw new Error(`Multiple main project entry files found ${this.#src}/app.{js|ts|cjs|mjs}`);
    }
    const [appFilePath] = paths;
    return requireProjectFile(appFilePath)
      .then(mod => mod.default);
  }

  /**
   * @param {string} command
   * @returns {Promise<void>}
   */
  async #loadCommand(command) {
    if (!this.#project) {
      throw new Error(`Must load #project before running #loadCommand`);
    }
    const commandsDir = resolve(this.#src, `./commands`);
    const commandConfig = this.#project.commands.find(c => c.entity === command || c.path === command);
    if (!commandConfig) {
      throw new Error(`Unable to find command "${command}"`);
    }
    const commandFilePath = resolve(commandsDir, commandConfig.path);
    let mod;
    try {
      mod = await import(commandFilePath);
    } catch (e) {
      throw new Error(`Unable to resolve command ${command} at ${commandFilePath}`);
    }

    if (!mod || !mod.default) {
      throw new Error(`Unable to run command ${command} at ${commandFilePath} - must return a default function that returns a WorkflowEvent payload`);
    }

    return mod.default;
  }


}
