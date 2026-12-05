import type {
  AssignMentorRequest,
  CreateManagerStaffRequest,
  CreateManagerTraineeRequest,
  ManagerStaffMember,
  ManagerTrainee,
  SetAccountActiveRequest,
  UpdateManagerStaffRequest,
  UpdateManagerTraineeRequest,
} from '@itp/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  assignTraineeMentor,
  createManagerStaff,
  createManagerTrainee,
  setManagerStaffActive,
  setManagerTraineeActive,
  updateManagerStaff,
  updateManagerTrainee,
} from '../../api/manager';
import type { ApiError } from '../../api/errors';
import { upsertById } from '../../lib/managerLists';
import { queryKeys } from '../../lib/queryKeys';

type UpdateStaffVariables = { staffId: string; body: UpdateManagerStaffRequest };
type UpdateTraineeVariables = { traineeId: string; body: UpdateManagerTraineeRequest };
type StaffActiveVariables = { staffId: string; body: SetAccountActiveRequest };
type TraineeActiveVariables = { traineeId: string; body: SetAccountActiveRequest };
type AssignMentorVariables = { traineeId: string; body: AssignMentorRequest };

function updateList<T extends { id: string; name: string }>(
  queryClient: ReturnType<typeof useQueryClient>,
  key: readonly unknown[],
  saved: T
): void {
  queryClient.setQueryData<T[]>(key, (current) => upsertById(current ?? [], saved));
}

function invalidateAdminTrainees(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: queryKeys.admin.trainees() });
}

/** Creates a mentor or manager account and refreshes only the staff list. */
export function useCreateManagerStaff() {
  const queryClient = useQueryClient();
  return useMutation<ManagerStaffMember, ApiError, CreateManagerStaffRequest>({
    mutationFn: (body) => createManagerStaff(body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.staff(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.staff() });
    },
  });
}

/** Updates an existing staff account. Trainees are untouched. */
export function useUpdateManagerStaff() {
  const queryClient = useQueryClient();
  return useMutation<ManagerStaffMember, ApiError, UpdateStaffVariables>({
    mutationFn: ({ staffId, body }) => updateManagerStaff(staffId, body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.staff(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.staff() });
    },
  });
}

/** Creates a trainee. The staff list is refreshed too, because mentor counts change. */
export function useCreateManagerTrainee() {
  const queryClient = useQueryClient();
  return useMutation<ManagerTrainee, ApiError, CreateManagerTraineeRequest>({
    mutationFn: (body) => createManagerTrainee(body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.trainees(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.trainees() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.staff() });
      invalidateAdminTrainees(queryClient);
    },
  });
}

/** Updates a trainee's own fields; mentor assignment has its own mutation. */
export function useUpdateManagerTrainee() {
  const queryClient = useQueryClient();
  return useMutation<ManagerTrainee, ApiError, UpdateTraineeVariables>({
    mutationFn: ({ traineeId, body }) => updateManagerTrainee(traineeId, body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.trainees(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.trainees() });
      invalidateAdminTrainees(queryClient);
    },
  });
}

export function useSetManagerStaffActive() {
  const queryClient = useQueryClient();
  return useMutation<ManagerStaffMember, ApiError, StaffActiveVariables>({
    mutationFn: ({ staffId, body }) => setManagerStaffActive(staffId, body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.staff(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.staff() });
    },
  });
}

export function useSetManagerTraineeActive() {
  const queryClient = useQueryClient();
  return useMutation<ManagerTrainee, ApiError, TraineeActiveVariables>({
    mutationFn: ({ traineeId, body }) => setManagerTraineeActive(traineeId, body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.trainees(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.trainees() });
      invalidateAdminTrainees(queryClient);
    },
  });
}

/**
 * Assigns or unassigns a mentor.
 *
 * The trainee list can be updated from the response, but the mentor's assigned
 * count changes too, so the staff list and the affected admin views are refreshed.
 */
export function useAssignTraineeMentor() {
  const queryClient = useQueryClient();
  return useMutation<ManagerTrainee, ApiError, AssignMentorVariables>({
    mutationFn: ({ traineeId, body }) => assignTraineeMentor(traineeId, body),
    onSuccess: (saved) => {
      updateList(queryClient, queryKeys.manager.trainees(), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.manager.staff() });
      invalidateAdminTrainees(queryClient);
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.trainee(saved.id) });
    },
  });
}
