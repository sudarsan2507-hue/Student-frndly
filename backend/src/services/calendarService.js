class CalendarService {
    constructor(storage) {
        this.storage = storage;
    }

    async getAggregatedEvents(userId) {
        const calendarEvents = await this.storage.findCalendarEventsByUserId(userId);
        const tests = await this.storage.findQuickTestsByUserId(userId);
        const skills = await this.storage.findSkillsByUserId(userId);
        const skillMap = new Map(skills.map(s => [s.id, s]));

        const normalizedEvents = calendarEvents.map(event => {
            const skill = skillMap.get(event.skillId);
            return {
                id: event.id,
                title: skill ? skill.name : 'Unknown Skill',
                date: event.date,
                type: event.type,
                skillId: event.skillId,
                status: event.status,
            };
        });

        // Only finished tests: opening a test creates a row, and an abandoned
        // one used to show up here as a "0%" result. `accuracy` is the 0-100
        // percentage; `score` is the raw count of correct answers.
        const normalizedTests = tests.filter(test => test.completedAt).map(test => {
            const skill = skillMap.get(test.skillId);
            return {
                id: test.id,
                title: `${skill ? skill.name : test.skillName || 'Unknown'} test`,
                date: test.completedAt,
                type: 'test',
                skillId: test.skillId,
                accuracy: test.accuracy == null ? null : Math.round(Number(test.accuracy)),
            };
        });

        return [...normalizedEvents, ...normalizedTests].sort((a, b) =>
            new Date(b.date) - new Date(a.date)
        );
    }

    async scheduleSession(userId, skillId, date) {
        const skills = await this.storage.findSkillsByUserId(userId);
        const skill = skills.find(s => s.id === skillId);
        if (!skill) throw new Error('Skill not found');

        return this.storage.createCalendarEvent({
            userId,
            skillId,
            date,
            type: 'scheduled',
            status: 'pending'
        });
    }

    async logPracticeSession(userId, skillId) {
        return this.storage.createCalendarEvent({
            userId,
            skillId,
            date: new Date().toISOString(),
            type: 'practice',
            status: 'completed'
        });
    }

    async deleteEvent(eventId, userId) {
        const events = await this.storage.findCalendarEventsByUserId(userId);
        const event = events.find(e => e.id === eventId);
        if (!event) throw new Error('Event not found or unauthorized');
        return this.storage.deleteCalendarEvent(eventId);
    }
}

export default CalendarService;
