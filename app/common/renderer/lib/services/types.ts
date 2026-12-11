import type {ServerType} from '../../constants/session-builder.js';
import type {CapabilityEntry} from '../../types/capabilities.js';
import type {SessionServer} from '../../types/session.js';

export type ServiceSource = 'local' | 'manual' | 'cloud';

export interface ServiceCapability {
  id: string;
  name: string;
  caps: CapabilityEntry[];
}

export interface ServiceDevice {
  id: string;
  name: string;
  platform: string;
  capabilityId: string;
  caps: CapabilityEntry[];
  /** Timestamp of a successful launch, or 0 for a legacy candidate. */
  lastUsed: number;
}

export interface Service {
  id: string;
  name: string;
  server: SessionServer;
  serverType: ServerType;
  source: ServiceSource;
  capabilities: ServiceCapability[];
  devices: ServiceDevice[];
  inventoryIsLocal?: boolean;
}

export type ServiceEndpoint = Pick<Service, 'server' | 'serverType'>;

export interface ServiceSettings {
  services: Service[];
  importedSessionIds: string[];
  migratedLastServer: boolean;
}
