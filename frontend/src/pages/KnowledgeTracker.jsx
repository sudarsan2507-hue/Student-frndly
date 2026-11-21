import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import knowledgeService from '../services/knowledgeService';
import { bandOf, bandLabel, AT_RISK, MASTERED } from '../utils/decayCalculations';
import './KnowledgeTracker.css';

// Test-result bars: accuracy is data, so it uses the data colours (via CSS classes).
const accuracyBand = (a) => (a >= 80 ? 'strong' : a >= 50 ? 'fading' : 'weak');

const KnowledgeTracker = () => {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [isSlowLoading, setIsSlowLoading] = useState(false);

    useEffect(() => {
        loadData();
    }, []);

    const loadData = async () => {
        let slowLoadingTimer;

        try {
            setLoading(true);
            setIsSlowLoading(false);
            setError('');

            slowLoadingTimer = setTimeout(() => {
                setIsSlowLoading(true);
            }, 5000);

            const response = await knowledgeService.getOverview({ timeoutMs: 12000 });
            const overviewData = response?.data;

            if (!overviewData || !Array.isArray(overviewData.skills) || !overviewData.stats) {
                throw new Error('Received unexpected knowledge data format');
            }

            setData(overviewData);
        } catch (err) {
            if (err.code === 'ECONNABORTED') {
                setError('Loading your skills took too long. Try again.');
            } else {
                setError(err.response?.data?.message || "Couldn't load your skills. Try again.");
            }
        } finally {
            clearTimeout(slowLoadingTimer);
            setLoading(false);
            setIsSlowLoading(false);
        }
    };

    if (loading) {
        return (
            <div className="knowledge-page" aria-busy="true">
                <header className="kt-head">
                    <h1>Knowledge</h1>
                    <p>How well each skill is holding up, and why.</p>
                </header>
                <div className="kt-skel"><div className="sk" /><div className="sk" /><div className="sk" /></div>
                {isSlowLoading && (
                    <p className="knowledge-loading-subtext">
                        This is taking longer than usual. <button onClick={loadData} className="retry-btn">Try again</button>
                    </p>
                )}
            </div>
        );
    }

    if (error) {
        return (
            <div className="knowledge-error">
                <p>{error}</p>
                <button onClick={loadData} className="retry-btn">Try again</button>
            </div>
        );
    }

    if (!data || !data.skills || data.skills.length === 0) {
        return (
            <div className="knowledge-empty">
                <h3>No skills yet</h3>
                <p>Add a skill and take a quick test. This page then shows how well it's holding up.</p>
                <Link to="/skills" className="btn btn-primary">Add a skill</Link>
            </div>
        );
    }

    const { skills, stats } = data;
    // Counts from the shared bands, so they match the Dashboard and Skills pages.
    const atRisk = skills.filter((s) => s.currentStrength < AT_RISK).length;
    const strong = skills.filter((s) => s.currentStrength >= MASTERED).length;

    return (
        <div className="knowledge-page">
            <header className="kt-head">
                <h1>Knowledge</h1>
                <p>How well each skill is holding up, and why.</p>
            </header>

            {/* Header Stats */}
            <dl className="kt-stats">
                <div>
                    <dt>Average strength</dt>
                    <dd>{stats.averageStrength}<small>%</small></dd>
                </div>
                <div>
                    <dt>Strong</dt>
                    <dd>{strong}</dd>
                </div>
                <div className={atRisk ? 'is-weak' : ''}>
                    <dt>At risk</dt>
                    <dd>{atRisk}</dd>
                </div>
            </dl>

            <div className="insights-container">
                <h2 className="kt-section-title">Skill by skill</h2>

                {skills.map(skill => {
                    const band = bandOf(skill.currentStrength);
                    return (
                    <div key={skill.id} className="insight-card">
                        <div className="insight-header">
                            <div className="insight-title">
                                <h3>{skill.name}</h3>
                                <span className="insight-category">{skill.category}</span>
                            </div>
                            <div className={`status-badge kt-band--${band}`}>
                                <span className="status-dot" />
                                {bandLabel[band]}
                            </div>
                        </div>

                        <div className="insight-body">
                            <div className="metric-column">
                                <div className="metric-item">
                                    <span className="metric-label">Current strength</span>
                                    <span className={`metric-value kt-band--${band}`}>
                                        {Math.round(skill.currentStrength)}%
                                    </span>
                                </div>
                                <div className="strength-bar-mini">
                                    <div className={`strength-fill kt-band--${band}`} style={{ width: `${skill.currentStrength}%` }} />
                                </div>

                                <div className="metric-item kt-tests-row">
                                    <span className="metric-label">Recent tests</span>
                                    <div className="test-history-mini">
                                        {skill.recentTests && skill.recentTests.slice().reverse().map((test, i) => (
                                            <div
                                                key={i}
                                                className={`history-bar kt-band--${accuracyBand(test.accuracy)}`}
                                                title={`${Math.round(test.accuracy)}% correct`}
                                                style={{ height: `${Math.max(20, test.accuracy)}%` }}
                                            />
                                        ))}
                                        {(!skill.recentTests || skill.recentTests.length === 0) && <span className="test-history-empty">No tests yet</span>}
                                    </div>
                                </div>
                            </div>

                            <div className="explanation-column">
                                <p className="explanation-text">{skill.decayExplanation}</p>
                                <Link to={`/skills/${skill.id}`} className="kt-open">See its decay curve</Link>
                            </div>
                        </div>
                    </div>
                    );
                })}
            </div>
        </div>
    );
};

export default KnowledgeTracker;
