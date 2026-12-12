import type { OptimizerSettings } from './optimizer.ts';

export interface Stat {
    name: string;
    type: number;
    value: string;
    final?: string;
    recommended?: boolean;
    rolls?: number;
    upgrades?: number;
}
export interface Disc {
    recommendedRolls?: number | null;
    recommendedUpgrades?: number | null;
    id: number;
    position: number;
    level: number;
    name: string;
    icon: string;
    rarity: string;
    main_properties: Stat[];
    properties: Stat[];
    set_effect: {
        id: number;
        name: string;
        two_piece_description: string;
        four_piece_description: string;
    };
}
export interface PhysicalDisc {
    physicalId: string;
    firstSeenAt: string;
    lastSeenAt: string;
    disc: Disc;
    equipped: null | {
        agentId: number;
        slot: number;
        match: 'exact-stats' | 'reviewed';
    };
    lockState: boolean | null;
    needsReview?: {
        reason: 'equipped-observation-changed';
        previousAgentId: number;
        previousSlot: number;
    };
    source: {
        kind: 'android-ocr';
        scanId: string;
        captureId: string;
        confidence: number;
        observedRolls: boolean;
    };
}
export interface DiscInventory {
    version: 1;
    updatedAt?: string;
    items: PhysicalDisc[];
    lastScan?: {
        scanId: string;
        acceptedAt: string;
        mode: 'manual-selection' | 'automatic-2340x1080';
        requestedScope: 'all' | 'filtered';
        filters: string;
        coverage: 'partial' | 'complete';
        coverageVerified: boolean;
        acceptedItems: number;
    };
}
export interface Agent {
    hoyolabRating?: { grade: string; score: number | null };
    recommendations?: {
        stats: Array<{ type: number; name: string; systemId: number | null }>;
        rolls: number | null;
        upgrades: number | null;
    };
    id: number;
    name: string;
    full_name: string;
    square_icon: string;
    rectangle_icon: string;
    faction_name: string;
    element: number;
    specialty: number;
    rarity: string;
    level: number;
    rank: number;
    properties: Stat[];
    discs: Disc[];
    skills: Array<{
        type: number;
        level: number;
        items: Array<{ title: string; text: string }>;
    }>;
    ranks: Array<{
        name: string;
        desc: string;
        position: number;
        unlocked: boolean;
    }>;
    potential?: { current: number };
    w_engine: null | {
        name: string;
        icon: string;
        rarity: string;
        level: number;
        refinement: number;
        main_properties: Stat[];
        properties: Stat[];
        effect_title: string;
        effect_description: string;
    };
}
/** A correction of a disc; a null replacement deletes it */
export interface DiscEdit {
    key: string;
    original: Disc;
    replacement: Disc | null;
}
export interface Snapshot {
    discEdits?: {
        version: 1;
        updatedAt: string;
        items: DiscEdit[];
    };
    optimizer?: OptimizerSettings;
    discInventory?: DiscInventory;
    uid: string;
    completedAt: string;
    complete: boolean;
    account: { nickname: string; level: number; server: string };
    summary: {
        agents: number;
        discs: number;
        equippedDiscs?: number;
        scannedDiscs?: number;
        wEngines: number;
        bangboos: number;
    };
    agents: Agent[];
}
export interface ImportState {
    running: boolean;
    message: string;
    outcome: 'success' | 'warning' | 'error' | null;
    finishedAt: string | null;
    token: string;
}
export interface AndroidDevice {
    serial: string;
    state: string;
    model: string;
    transportId?: string;
}
export interface AndroidStatus {
    adb: { installed: boolean };
    devices: AndroidDevice[];
    ocr: { engine: string; ready: boolean; language: string; message: string };
    automation: { available: boolean; reason: string };
    recoverableSessionId?: string | null;
}
export interface AndroidScanItem {
    id: string;
    capturedAt: string;
    dimensions: { width: number; height: number };
    screenshotUrl: string;
    disc: Disc | null;
    issues: string[];
    warnings: string[];
    confidence: number;
    observedRolls: boolean;
    equippedOwner: { agentId: number; name: string } | null;
    included: boolean;
    reconciliation: {
        reviewRequired: boolean;
        decision: string | null;
        existingCandidates: string[];
        equippedCandidates: Array<{
            agentId: number;
            agentName: string;
            slot: number;
        }>;
    };
}
export interface AndroidScanSession {
    version: 1;
    id: string;
    uid: string;
    createdAt: string;
    updatedAt: string;
    status:
        | 'capturing'
        | 'running'
        | 'reviewing'
        | 'failed'
        | 'cancelled'
        | 'accepted';
    device: { model: string };
    scope: {
        requested: 'all' | 'filtered';
        filters: string;
        mode: 'manual-selection' | 'automatic-2340x1080';
        coverage: 'partial' | 'complete';
        coverageVerified: boolean;
    };
    expectedCount?: number;
    progress?: number;
    message: string;
    items: AndroidScanItem[];
}
