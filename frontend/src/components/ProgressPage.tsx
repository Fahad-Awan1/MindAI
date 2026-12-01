import React, { useEffect, useMemo, useState } from 'react';
import { Award, BarChart3, BookOpen, Flame, Layers, Loader2, MessageSquareText, Target, TrendingUp, TriangleAlert, Trophy } from 'lucide-react';
import { Progress, StudySetSummary } from '../types';
import { progressAPI, getErrorMessage } from '../services/api';
import { ActivityChart, AccuracyTrend, MasteryList } from './ProgressCharts';
import { CountUp, PageHeader, Reveal } from '../motion';

const card = 'bg-white/90 backdrop-blur rounded-[1.75rem] shadow-[0_2px_15px_-3px_rgba(0,0,0,0.06),0_10px_20px_-2px_rgba(0,0,0,0.03)] border border-slate-100';

interface StatProps {
  icon: React.ElementType;
  tone: string;
  label: string;
  value: React.ReactNode;
  detail: string;
  delay?: number;
}

const Stat: React.FC<StatProps> = ({ icon: Icon, tone, label, value, detail, delay = 0 }) => (
  <Reveal delay={delay} className="h-full">
    <div className={`${card} p-5 flex items-center gap-4 h-full`}>
      <div className={`w-12 h-12 rounded-2xl text-white flex items-center justify-center shadow-lg flex-shrink-0 ${tone}`}>
        <Icon className="w-6 h-6" />
      </div>
      <div className="min-w-0">
        <p className="text-[11px] text-slate-400 font-bold uppercase tracking-[0.14em]">{label}</p>
        <p className="text-2xl font-display font-bold text-slate-900 leading-tight tabular-nums">{value}</p>
        <p className="text-xs text-slate-500 truncate">{detail}</p>
      </div>
    </div>
  </Reveal>
);

const Section: React.FC<{ title: string; subtitle?: string; icon: React.ElementType; children: React.ReactNode; className?: string }> = ({ title, subtitle, icon: Icon, children, className = '' }) => (
  <Reveal className={className}>
    <section className={`${card} p-6 md:p-7 h-full`}>
      <div className="flex items-center gap-2 mb-1">
        <Icon className="w-4 h-4 text-primary-600" />
        <h2 className="font-display font-bold text-lg text-slate-900">{title}</h2>
      </div>
      {subtitle && <p className="text-xs text-slate-400 mb-5">{subtitle}</p>}
      {children}
    </section>
  </Reveal>
);

interface ProgressPageProps {
  onOpenSet: (set: StudySetSummary) => void;
}

/** Everything MindAI tracks about the student's studying, on one screen. */
export const ProgressPage: React.FC<ProgressPageProps> = ({ onOpenSet }) => {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    progressAPI.get()
      .then(p => { if (!cancelled) setProgress(p); })
      .catch(err => { if (!cancelled) setError(getErrorMessage(err, 'Could not load your progress.')); });
    return () => { cancelled = true; };
  }, []);

  // Weakest topics across all documents (at least 2 attempts, lowest accuracy first)
  const weakTopics = useMemo(() => {
    if (!progress) return [];
    return progress.mastery
      .flatMap(m => m.weak_topics.map(t => ({ ...t, document: m.document_title, pct: t.total ? Math.round((100 * t.correct) / t.total) : 0 })))
      .filter(t => t.total >= 2)
      .sort((a, b) => a.pct - b.pct)
      .slice(0, 8);
  }, [progress]);

  if (error) {
    return <div className="p-6 md:p-10 max-w-6xl mx-auto"><p className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</p></div>;
  }
  if (!progress) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="w-8 h-8 text-primary-500 animate-spin" /></div>;
  }

  const t = progress.totals;
  const badges = progress.badges || [];
  const earned = badges.filter(b => b.earned).length;
  const quizSets = progress.recent_sets.filter(s => s.kind !== 'study_group');

  return (
    <div className="p-5 md:p-10 w-full max-w-7xl mx-auto pb-24 space-y-8">
      <PageHeader
        eyebrow="Progress"
        title="How your studying is going"
        accent={['studying']}
        tone="text-primary-600"
        icon={<TrendingUp className="w-4 h-4 text-primary-600" />}
        subtitle="Your streak, quiz scores over time, how well you know each document and the topics you get wrong most often."
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <Stat icon={Flame} tone="bg-gradient-to-br from-orange-400 to-rose-500" label="Study streak"
          value={<><CountUp value={progress.current_streak_days} /> {progress.current_streak_days === 1 ? 'day' : 'days'}</>}
          detail={`Longest: ${progress.longest_streak_days} days · ${progress.studied_today ? 'studied today' : 'not studied today yet'}`} />
        <Stat delay={60} icon={Target} tone="bg-gradient-to-br from-emerald-400 to-teal-500" label="Quiz accuracy"
          value={t.avg_quiz_accuracy_pct != null ? <CountUp value={t.avg_quiz_accuracy_pct} suffix="%" /> : '–'}
          detail={`${t.quizzes_taken} quiz${t.quizzes_taken === 1 ? '' : 'zes'} taken`} />
        <Stat delay={120} icon={Layers} tone="bg-gradient-to-br from-amber-400 to-orange-500" label="Flashcards reviewed"
          value={<CountUp value={t.cards_reviewed} />}
          detail={t.cards_reviewed ? `${Math.round((100 * t.cards_known) / t.cards_reviewed)}% known · ${progress.cards_due_now} due now` : `${progress.cards_due_now} due now`} />
        <Stat delay={180} icon={MessageSquareText} tone="bg-gradient-to-br from-violet-500 to-indigo-600" label="Questions asked"
          value={<CountUp value={t.chat_questions} />} detail="In chats with your documents" />
        <Stat delay={240} icon={BookOpen} tone="bg-gradient-to-br from-sky-500 to-blue-600" label="Study sets"
          value={<CountUp value={t.study_sets} />} detail={`From ${t.documents} document${t.documents === 1 ? '' : 's'}`} />
        <Stat delay={300} icon={Trophy} tone="bg-gradient-to-br from-fuchsia-500 to-pink-600" label="Level"
          value={<>{progress.level ?? 1} <span className="text-base font-semibold text-slate-400">· <CountUp value={progress.xp ?? 0} /> XP</span></>}
          detail={`${Math.max(0, (progress.next_level_xp ?? 100) - (progress.xp ?? 0))} XP to the next level · ${earned}/${badges.length} badges`} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Section title="Activity" subtitle="Quizzes, flashcards, tutoring and chat · last 14 days" icon={BarChart3}>
          <ActivityChart days={progress.daily_activity} />
        </Section>
        <Section title="Quiz scores" subtitle="Score on each of your recent quiz attempts" icon={TrendingUp}>
          <AccuracyTrend points={progress.quiz_trend} />
        </Section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <Section className="lg:col-span-3" title="Mastery per document" subtitle="Based on your last 3 quiz, exam and teach-back scores (70%) and flashcard reviews (30%)" icon={Target}>
          <MasteryList items={progress.mastery} />
        </Section>
        <Section className="lg:col-span-2" title="Weak topics" subtitle="Topics you answer wrong most often" icon={TriangleAlert}>
          {weakTopics.length === 0 ? (
            <p className="text-sm text-slate-400">Take a few quizzes and your weakest topics will show up here.</p>
          ) : (
            <ul className="space-y-3">
              {weakTopics.map(w => (
                <li key={`${w.document}-${w.topic}`}>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="font-semibold text-slate-800 truncate">{w.topic}</span>
                    <span className="tabular-nums text-slate-500 flex-shrink-0">{w.correct}/{w.total} · {w.pct}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 mt-1.5 overflow-hidden">
                    <div className={`h-full rounded-full ${w.pct < 50 ? 'bg-rose-500' : 'bg-amber-500'}`} style={{ width: `${Math.max(4, w.pct)}%` }} />
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 truncate">{w.document}</p>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {badges.length > 0 && (
        <Section title="Badges" subtitle={`${earned} of ${badges.length} earned`} icon={Award}>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {badges.map(b => (
              <div key={b.id} className={`rounded-2xl border p-4 ${b.earned ? 'border-amber-200 bg-amber-50/60' : 'border-slate-100 bg-slate-50/60 opacity-70'}`}>
                <p className={`font-bold text-sm ${b.earned ? 'text-amber-800' : 'text-slate-500'}`}>{b.title}{b.earned ? ' · earned' : ''}</p>
                <p className="text-xs text-slate-500 mt-1">{b.description}</p>
              </div>
            ))}
          </div>
        </Section>
      )}

      {quizSets.length > 0 && (
        <Section title="Recently made" subtitle="Open a saved quiz, deck, plan or paper" icon={BookOpen}>
          <ul className="divide-y divide-slate-100">
            {quizSets.slice(0, 8).map(s => (
              <li key={s.id}>
                <button onClick={() => onOpenSet(s)} className="w-full flex items-center justify-between gap-3 py-3 text-left hover:text-primary-700">
                  <span className="text-sm font-semibold text-slate-800 truncate">{s.title}</span>
                  <span className="text-xs text-slate-400 flex-shrink-0">{new Date(s.created_at).toLocaleDateString()}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
};
