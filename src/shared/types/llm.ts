// Claude CLI stream event types (adapted from GetGud's types/index.ts)

export interface ClaudeSystemInit {
  type: 'system';
  subtype: 'init';
  session_id: string;
  tools: string[];
  model: string;
}

export interface ClaudeContentBlock {
  type: 'text' | 'tool_use';
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export interface ClaudeAssistantMessage {
  type: 'assistant';
  message: {
    content: ClaudeContentBlock[];
    usage: {
      input_tokens: number;
      output_tokens: number;
    };
  };
  session_id: string;
}

export interface ClaudeResult {
  type: 'result';
  subtype: 'success' | 'error';
  is_error: boolean;
  result: string;
  session_id: string;
  total_cost_usd: number;
  usage: {
    input_tokens: number;
    output_tokens: number;
  };
  error?: string;
}

// Emitted by --include-partial-messages: wraps raw API streaming events (text_delta, etc.)
export interface ClaudeStreamEventWrapper {
  type: 'stream_event';
  event: {
    type: string;
    index?: number;
    delta?: {
      type: string;
      text?: string;
    };
  };
}

export type ClaudeStreamEvent = ClaudeSystemInit | ClaudeAssistantMessage | ClaudeResult | ClaudeStreamEventWrapper;

// Provider types
export type LLMProvider = 'cli';

export interface LLMResponse {
  text: string;
  provider: LLMProvider;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}

export interface LLMClientConfig {
  defaultProvider?: LLMProvider;
  cliTimeout?: number;
  maxRetries?: number;
  maxPromptBytes?: number;
  rateLimitMaxRequests?: number;  // default: 10; hydeLlmClient uses 10; extractionLlmClient uses 60
}
