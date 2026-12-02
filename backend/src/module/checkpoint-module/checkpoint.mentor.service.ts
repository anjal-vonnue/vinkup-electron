import type {
  AdminTraineeCheckpointAttempt,
  AdminTraineeCheckpointAttemptDetail,
} from '@itp/types';
import { NotFoundError } from '../../errors/AppError';
import { toAdminTraineeCheckpointAttempt, toManagerAttemptDetail } from './checkpoint.mapper';
import { CheckpointRepository } from './checkpoint.repository';

const repository = new CheckpointRepository();

/**
 * Read-only checkpoint results for one trainee. Access is already checked by
 * `requireAssignedTrainee`; every query is also scoped by `traineeId` here, so an
 * attempt id from another trainee can never be read through this route.
 */
export class CheckpointMentorService {
  listTraineeAttempts = async (traineeId: string): Promise<AdminTraineeCheckpointAttempt[]> => {
    const rows = await repository.listAttemptsForTrainee(traineeId);
    return rows.map(toAdminTraineeCheckpointAttempt);
  };

  /**
   * The header view's one-stop result list. Every row belongs to a trainee the
   * mentor is currently assigned, so switching the header tab is equivalent to
   * opening each trainee page one by one.
   */
  listMentorAttempts = async (mentorId: string): Promise<AdminTraineeCheckpointAttempt[]> => {
    const rows = await repository.listAttemptsForMentor(mentorId);
    return rows.map(toAdminTraineeCheckpointAttempt);
  };

  getTraineeAttempt = async (
    traineeId: string,
    attemptId: string
  ): Promise<AdminTraineeCheckpointAttemptDetail> => {
    const row = await repository.findAttemptDetailForTrainee(attemptId, traineeId);
    if (!row) throw new NotFoundError('Attempt not found.');
    return toManagerAttemptDetail(row);
  };
}
