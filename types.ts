
export interface GroundingChunk {
    web?: {
        uri: string;
        title: string;
    };
    maps?: {
        uri: string;
        title: string;
    };
}

export interface ChatMessageType {
    sender: 'user' | 'assistant';
    text: string;
    sources?: GroundingChunk[];
    searchQueries?: string[];
    isLoading?: boolean;
}

export type ActiveTab = 'live' | 'text';
