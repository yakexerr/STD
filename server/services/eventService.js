'use strict';

class EventService {
    constructor() {
        this.events = [];
    }

    log(type, message) {
        const event = {
            id: Date.now() + Math.random(),
            timestamp: new Date().toISOString(),
            type: type, // 'ERROR', 'WARNING', 'SUCCESS', 'INFO'
            message: message
        };
        this.events.unshift(event); // Новые сверху
        if (this.events.length > 50) this.events.pop(); // Храним только 50
        console.log(`[EVENT ${type}] ${message}`);
    }

    getEvents() {
        return this.events;
    }
}

module.exports = new EventService();