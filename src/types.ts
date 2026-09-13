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
export interface Agent {
    hoyolabRating?: { grade: string; score: number | null };
    recommendations?: {
        stats: { type: number; name: string; systemId: number | null }[];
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
    skills: {
        type: number;
        level: number;
        items: { title: string; text: string }[];
    }[];
    ranks: {
        name: string;
        desc: string;
        position: number;
        unlocked: boolean;
    }[];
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
export interface Snapshot {
    optimizer?: import('./optimizer.ts').OptimizerSettings;
    uid: string;
    completedAt: string;
    complete: boolean;
    account: { nickname: string; level: number; server: string };
    summary: {
        agents: number;
        discs: number;
        wEngines: number;
        bangboos: number;
    };
    agents: Agent[];
}
export interface ImportState {
    running: boolean;
    message: string;
    outcome: 'success' | 'error' | null;
    finishedAt: string | null;
    token: string;
}
