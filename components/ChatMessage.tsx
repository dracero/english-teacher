
import React from 'react';
import type { ChatMessageType } from '../types';

interface ChatMessageProps {
    message: ChatMessageType;
}

export const ChatMessage: React.FC<ChatMessageProps> = ({ message }) => {
    const isUser = message.sender === 'user';

    const renderTextWithLinks = (text: string) => {
        const urlRegex = /(https?:\/\/[^\s]+)/g;
        return text.split(urlRegex).map((part, index) => {
            if (part.match(urlRegex)) {
                return <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">{part}</a>;
            }
            return part;
        });
    };
    
    if (message.isLoading) {
        return (
             <div className="flex justify-start">
                <div className="p-3 rounded-lg bg-gray-700 text-gray-200">
                    <div className="flex items-center space-x-2">
                        <div className="w-2 h-2 bg-blue-400 rounded-full animate-pulse"></div>
                        <div className="w-2 h-2 bg-blue-400 rounded-full animate-pulse delay-75"></div>
                        <div className="w-2 h-2 bg-blue-400 rounded-full animate-pulse delay-150"></div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}>
            <div className={`p-3 rounded-lg max-w-xs lg:max-w-sm ${isUser ? 'bg-blue-700 text-white' : 'bg-gray-700 text-gray-200'}`}>
                <p className="text-sm whitespace-pre-wrap">{renderTextWithLinks(message.text)}</p>
            </div>

            {/* Render Search Queries if Google Grounding was triggered */}
            {!isUser && message.searchQueries && message.searchQueries.length > 0 && (
                <div className="mt-2 text-[11px] text-gray-400 max-w-xs lg:max-w-sm bg-gray-800/80 p-2 rounded-md border border-gray-700/60">
                    <span className="font-semibold text-blue-400 flex items-center gap-1 mb-1">
                        🔍 Búsqueda en Google:
                    </span>
                    <div className="flex flex-wrap gap-1">
                        {message.searchQueries.map((query, idx) => (
                            <span key={idx} className="bg-gray-700 text-gray-300 px-1.5 py-0.5 rounded text-[10px]">
                                {query}
                            </span>
                        ))}
                    </div>
                </div>
            )}

            {/* Render Sources */}
            {!isUser && message.sources && message.sources.length > 0 && (
                <div className="mt-2 text-xs text-gray-400 max-w-xs lg:max-w-sm bg-gray-800/80 p-2 rounded-md border border-gray-700/60">
                    <h4 className="font-semibold text-gray-300 mb-1 flex items-center gap-1 text-[11px]">
                        🌐 Fuentes Web:
                    </h4>
                    <ul className="space-y-1">
                        {message.sources.map((source, index) => (
                           source.web && (
                                <li key={index} className="truncate text-[11px]">
                                    <a
                                        href={source.web.uri}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-400 hover:underline flex items-center gap-1"
                                        title={source.web.title || source.web.uri}
                                    >
                                        • {source.web.title || source.web.uri}
                                    </a>
                                </li>
                            )
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
};
