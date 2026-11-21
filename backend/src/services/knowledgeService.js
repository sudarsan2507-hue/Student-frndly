/**
 * Knowledge service
 * Business logic for knowledge tracking and decay analysis
 */
class KnowledgeService {
    constructor(storage, skillService, quickTestService) {
        this.storage = storage;
        this.skillService = skillService;
        this.quickTestService = quickTestService;
    }

    /**
     * Get knowledge overview for a user.
     * Always returns a valid structured object even with no data.
     * @param {string} userId - User ID
     * @returns {Promise<Object>} { skills, stats, recentActivity }
     */
    async getKnowledgeOverview(userId) {
        // Get all user skills with calculated strength
        const skills = await this.skillService.getUserSkills(userId) || [];

        // Get all user test history
        const allTests = await this.storage.findQuickTestsByUserId(userId) || [];
        const completedTests = allTests
            .filter(t => t && t.completedAt)
            .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));

        // Organize tests by skill (keep last 5 per skill)
        const testsBySkill = {};
        completedTests.forEach(test => {
            if (!test || !test.skillId) return;
            if (!testsBySkill[test.skillId]) testsBySkill[test.skillId] = [];
            if (testsBySkill[test.skillId].length < 5) {
                testsBySkill[test.skillId].push(test);
            }
        });

        const enrichedSkills = skills.map(skill => {
            if (!skill) return null;

            const tests = testsBySkill[skill.id] || [];

            // FIX: use test.accuracy (0-100 percentage), NOT test.score (raw correct count e.g. 3)
            const avgAccuracy = tests.length > 0
                ? tests.reduce((sum, t) => sum + (Number(t.accuracy) || 0), 0) / tests.length
                : 0;

            // The band (Strong / Fading / At risk) is derived from currentStrength
            // on the client with the shared thresholds, so it can't disagree with
            // other pages. This only explains WHY, in the skill's own numbers.
            const decayMultiplier = Number(skill.adaptiveDecayMultiplier) || 1.0;
            const halfLife = Number(skill.halfLife) || 7;
            const daysSince = Math.floor(Number(skill.daysSinceLastPractice) || 0); // whole days for display
            const why = [];
            if (daysSince > halfLife * 2) why.push(`Not practised for ${daysSince} days, more than twice its ${halfLife}-day half-life.`);
            else if (daysSince > halfLife) why.push(`Last practised ${daysSince} days ago, past its ${halfLife}-day half-life.`);
            else why.push(daysSince === 0 ? 'Practised today.' : `Practised ${daysSince} day${daysSince === 1 ? '' : 's'} ago, within its ${halfLife}-day half-life.`);
            if (decayMultiplier < 0.8) why.push('Strong test results are slowing its decay.');
            else if (decayMultiplier > 1.2) why.push('Recent low test scores are speeding up its decay.');
            else if (tests.length) why.push(`Average of the last ${tests.length} test${tests.length === 1 ? '' : 's'}: ${Math.round(avgAccuracy)}% correct.`);
            else why.push('No tests yet; a quick test measures it properly.');
            const decayExplanation = why.join(' ');

            return {
                ...skill,
                recentTests: tests,
                avgTestAccuracy: Math.round(avgAccuracy),
                decayExplanation,
                totalTests: tests.length
            };
        }).filter(Boolean);

        // Safe aggregate stats
        const stats = {
            totalSkills: enrichedSkills.length,
            totalTests: completedTests.length,
            averageStrength: enrichedSkills.length > 0
                ? Math.round(
                    enrichedSkills.reduce((sum, s) => sum + (Number(s.currentStrength) || 0), 0)
                    / enrichedSkills.length
                )
                : 0,
            skillsNeedingAttention: enrichedSkills.filter(s => (Number(s.currentStrength) || 0) < 40).length, // AT_RISK, same as the frontend bands
            skillsStrong: enrichedSkills.filter(s => (Number(s.currentStrength) || 0) >= 70).length
        };

        return {
            skills: enrichedSkills,
            stats,
            recentActivity: completedTests.slice(0, 10)
        };
    }
}

export default KnowledgeService;
