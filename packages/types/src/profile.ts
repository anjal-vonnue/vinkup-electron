export type ProfileDay = {
  date: string;
  timeSpentSeconds: number;
  typingWpm: number | null;
  isToday: boolean;
};

export type ProfileData = {
  trainee: {
    name: string;
    email: string;
    track: string;
    currentDay: number;
    totalDays: number;
    /** The mentor currently responsible for this trainee, or null when unassigned. */
    mentor: {
      name: string;
      email: string;
    } | null;
  };

  total: {
    activeSeconds: number;
    codingSeconds: number;
  };

  typing: {
    latestWpm: number | null;
    latestAccuracy: number | null;
  };

  dailyActivity: ProfileDay[];
};
