// Read-only history returned by the Rust daemon.
export interface CompositionEditHistoryEntry {
 id: string;
 timestamp: number;
 source: 'ui'|'agent';
 label: string;
 parameters: string[];
 undone: boolean;
 current: boolean;
}
