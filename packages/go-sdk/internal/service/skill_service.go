package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
)

// SkillService handles business logic for skill-related operations.
type SkillService struct {
	container    interfaces.Container
	retryer      *Retryer
	errorHandler *ErrorHandler
	logger       *slog.Logger
	taskPoller   *TaskPoller
}

// NewSkillService creates a new SkillService instance.
func NewSkillService(c interfaces.Container) *SkillService {
	cfg := c.Config()
	eh := NewErrorHandler()
	retryer := NewRetryer(cfg.MaxRetries(), cfg.RetryBaseDelay(), cfg.RetryMaxDelay())
	logger := cfg.Logger().With("module", "skill-service")
	return &SkillService{
		container:    c,
		retryer:      retryer,
		errorHandler: eh,
		logger:       logger,
		taskPoller:   NewTaskPoller(c.SkillRouter(), logger),
	}
}

// GetSkill returns detailed information about a specific skill with retry support.
func (s *SkillService) GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error) {
	var skill *model.SkillInfo
	err := s.retryer.Do(ctx, func() error {
		var e error
		skill, e = s.container.SkillRouter().GetSkill(ctx, skillID, skillChannel)
		if e != nil {
			return s.errorHandler.Classify(e, "GetSkill")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "GetSkill", "error", err)
		return nil, err
	}
	return skill, nil
}

// ListSkills returns a list of skills with retry support.
func (s *SkillService) ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error) {
	var skills []*model.SkillItem
	err := s.retryer.Do(ctx, func() error {
		var e error
		skills, e = s.container.SkillRouter().ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber)
		if e != nil {
			return s.errorHandler.Classify(e, "ListSkills")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "ListSkills", "error", err)
		return nil, err
	}
	return skills, nil
}

// ListInstalledSkills returns a list of installed skills with retry support.
func (s *SkillService) ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error) {
	return s.ListInstalledSkillsWithSubAgentProvider(ctx, identityId, categoryID, skillName, "")
}

func (s *SkillService) ListInstalledSkillsWithSubAgentProvider(ctx context.Context, identityId, categoryID, skillName string, subAgentProvider string) ([]*model.InstalledSkill, error) {
	var skills []*model.InstalledSkill
	err := s.retryer.Do(ctx, func() error {
		var e error
		skills, e = func() ([]*model.InstalledSkill, error) {
			if subAgentProvider == "" {
				return s.container.SkillRouter().ListInstalledSkills(ctx, identityId, categoryID, skillName)
			}
			scoped, ok := s.container.SkillRouter().(interface {
				ListInstalledSkillsWithSubAgentProvider(context.Context, string, string, string, string) ([]*model.InstalledSkill, error)
			})
			if !ok {
				return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
			}
			return scoped.ListInstalledSkillsWithSubAgentProvider(ctx, identityId, categoryID, skillName, subAgentProvider)
		}()
		if e != nil {
			return s.errorHandler.Classify(e, "ListInstalledSkills")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "ListInstalledSkills", "error", err)
		return nil, err
	}
	return skills, nil
}

// ListCategories returns all skill categories with retry support.
func (s *SkillService) ListCategories(ctx context.Context) ([]*model.SkillCategory, error) {
	var categories []*model.SkillCategory
	err := s.retryer.Do(ctx, func() error {
		var e error
		categories, e = s.container.SkillRouter().ListCategories(ctx)
		if e != nil {
			return s.errorHandler.Classify(e, "ListCategories")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "ListCategories", "error", err)
		return nil, err
	}
	return categories, nil
}

// SetSkillEnabled enables or disables skills with retry support.
func (s *SkillService) SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error) {
	return s.SetSkillEnabledWithSubAgentProvider(ctx, identityId, skillNames, enabled, "")
}

func (s *SkillService) SetSkillEnabledWithSubAgentProvider(ctx context.Context, identityId string, skillNames []string, enabled bool, subAgentProvider string) ([]string, error) {
	var taskIDs []string
	err := s.retryer.Do(ctx, func() error {
		var e error
		taskIDs, e = func() ([]string, error) {
			if subAgentProvider == "" {
				return s.container.SkillRouter().SetSkillEnabled(ctx, identityId, skillNames, enabled)
			}
			scoped, ok := s.container.SkillRouter().(interface {
				SetSkillEnabledWithSubAgentProvider(context.Context, string, []string, bool, string) ([]string, error)
			})
			if !ok {
				return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
			}
			return scoped.SetSkillEnabledWithSubAgentProvider(ctx, identityId, skillNames, enabled, subAgentProvider)
		}()
		if e != nil {
			return s.classifySkillMutationError(e, "SetSkillEnabled")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "SetSkillEnabled", "error", err)
		return nil, err
	}
	return taskIDs, nil
}

// GetOperationTask returns the status of an operation task with retry support.
func (s *SkillService) GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error) {
	var task *model.OperationTask
	err := s.retryer.Do(ctx, func() error {
		var e error
		task, e = s.container.SkillRouter().GetOperationTask(ctx, taskID)
		if e != nil {
			return s.errorHandler.Classify(e, "GetOperationTask")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "GetOperationTask", "error", err)
		return nil, err
	}
	return task, nil
}

// BatchGetOperationTask returns the status of multiple operation tasks with retry support.
func (s *SkillService) BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error) {
	var tasks []*model.OperationTask
	err := s.retryer.Do(ctx, func() error {
		var e error
		tasks, e = s.container.SkillRouter().BatchGetOperationTask(ctx, taskIDs)
		if e != nil {
			return s.errorHandler.Classify(e, "BatchGetOperationTask")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "BatchGetOperationTask", "error", err)
		return nil, err
	}
	return tasks, nil
}

// SetSkillEnabledAndWait enables/disables skills and polls until all operations complete.
// It returns the final operation task results after all tasks reach a terminal state (success/failed).
func (s *SkillService) SetSkillEnabledAndWait(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]*model.OperationTask, error) {
	return s.SetSkillEnabledAndWaitWithSubAgentProvider(ctx, identityId, skillNames, enabled, "")
}

func (s *SkillService) SetSkillEnabledAndWaitWithSubAgentProvider(ctx context.Context, identityId string, skillNames []string, enabled bool, subAgentProvider string) ([]*model.OperationTask, error) {
	// Step 1: Call SetSkillEnabled to get taskIds
	taskIDs, err := s.SetSkillEnabledWithSubAgentProvider(ctx, identityId, skillNames, enabled, subAgentProvider)
	if err != nil {
		return nil, err
	}
	if len(taskIDs) == 0 {
		return nil, nil
	}

	// Step 2: Delegate to centralized TaskPoller
	return s.waitAcceptedTasks(ctx, taskIDs)
}

// EntInstallSkillsAndWait installs skills and polls until all operations complete.
// It returns the final operation task results after all tasks reach a terminal state.
func (s *SkillService) EntInstallSkillsScopedAndWait(ctx context.Context, identityId string, skillIDs []string, provider, platform string) ([]*model.OperationTask, error) {
	return s.EntInstallSkillsScopedAndWaitWithSubAgentProvider(ctx, identityId, skillIDs, provider, platform, "")
}

func (s *SkillService) EntInstallSkillsScopedAndWaitWithSubAgentProvider(ctx context.Context, identityId string, skillIDs []string, provider, platform string, subAgentProvider string) ([]*model.OperationTask, error) {
	// Step 1: Call EntInstallSkills to get operation tasks
	result, err := s.entInstallSkills(ctx, identityId, skillIDs, provider, platform, subAgentProvider)
	if err != nil {
		return nil, err
	}

	// Step 2: Extract taskIDs
	var taskIDs []string
	for _, task := range result.OperationTasks {
		if task.TaskId != "" {
			taskIDs = append(taskIDs, task.TaskId)
		}
	}

	if len(taskIDs) == 0 {
		return nil, nil // No tasks to poll (all may have been skipped)
	}

	// Step 3: Delegate to centralized TaskPoller
	return s.waitAcceptedTasks(ctx, taskIDs)
}

// EntUninstallSkillsAndWait uninstalls skills and polls until all operations complete.
// It returns the final operation task results after all tasks reach a terminal state.
func (s *SkillService) EntUninstallSkillsScopedAndWait(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo, provider, platform string) ([]*model.OperationTask, error) {
	return s.EntUninstallSkillsScopedAndWaitWithSubAgentProvider(ctx, identityId, skillInfos, provider, platform, "")
}

func (s *SkillService) EntUninstallSkillsScopedAndWaitWithSubAgentProvider(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo, provider, platform string, subAgentProvider string) ([]*model.OperationTask, error) {
	// Step 1: Call EntUninstallSkills to get operation tasks
	result, err := s.entUninstallSkills(ctx, identityId, skillInfos, provider, platform, subAgentProvider)
	if err != nil {
		return nil, err
	}

	// Step 2: Extract taskIDs
	var taskIDs []string
	for _, task := range result.OperationTasks {
		if task.TaskId != "" {
			taskIDs = append(taskIDs, task.TaskId)
		}
	}

	if len(taskIDs) == 0 {
		return nil, nil // No tasks to poll (all may have been skipped)
	}

	// Step 3: Delegate to centralized TaskPoller
	return s.waitAcceptedTasks(ctx, taskIDs)
}

// ListAgentAuthedSkills returns the list of skills authorized for an agent with retry support.
func (s *SkillService) ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error) {
	return s.ListAgentAuthedSkillsWithSubAgentProvider(ctx, identityId, agentPlatform, agentProvider, "")
}

func (s *SkillService) ListAgentAuthedSkillsWithSubAgentProvider(ctx context.Context, identityId string, agentPlatform string, agentProvider string, subAgentProvider string) (*model.ListAgentAuthedSkillsResult, error) {
	var result *model.ListAgentAuthedSkillsResult
	err := s.retryer.Do(ctx, func() error {
		var e error
		result, e = func() (*model.ListAgentAuthedSkillsResult, error) {
			if subAgentProvider == "" {
				return s.container.SkillRouter().ListAgentAuthedSkills(ctx, identityId, agentPlatform, agentProvider)
			}
			scoped, ok := s.container.SkillRouter().(interface {
				ListAgentAuthedSkillsWithSubAgentProvider(context.Context, string, string, string, string) (*model.ListAgentAuthedSkillsResult, error)
			})
			if !ok {
				return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
			}
			return scoped.ListAgentAuthedSkillsWithSubAgentProvider(ctx, identityId, agentPlatform, agentProvider, subAgentProvider)
		}()
		if e != nil {
			return s.errorHandler.Classify(e, "ListAgentAuthedSkills")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "ListAgentAuthedSkills", "error", err)
		return nil, err
	}
	return result, nil
}

// EntInstallSkills installs skills for the enterprise with retry support.
func (s *SkillService) entInstallSkills(ctx context.Context, identityId string, skillIDs []string, provider, platform, subAgentProvider string) (*model.EntInstallSkillsResult, error) {
	var result *model.EntInstallSkillsResult
	err := s.retryer.Do(ctx, func() error {
		var e error
		if subAgentProvider != "" {
			scoped, ok := s.container.SkillRouter().(interface {
				EntInstallSkillsScopedWithSubAgentProvider(context.Context, string, []string, string, string, string) (*model.EntInstallSkillsResult, error)
			})
			if !ok {
				e = model.NewBusinessError("UNSUPPORTED", "not_started")
			} else {
				result, e = scoped.EntInstallSkillsScopedWithSubAgentProvider(ctx, identityId, skillIDs, provider, platform, subAgentProvider)
			}
		} else if scoped, ok := s.container.SkillRouter().(interface {
			EntInstallSkillsScoped(context.Context, string, []string, string, string) (*model.EntInstallSkillsResult, error)
		}); ok {
			result, e = scoped.EntInstallSkillsScoped(ctx, identityId, skillIDs, provider, platform)
		} else if provider != "" || platform != "" {
			e = fmt.Errorf("UNSUPPORTED")
		} else {
			result, e = s.container.SkillRouter().EntInstallSkills(ctx, identityId, skillIDs)
		}
		if e != nil {
			return s.classifySkillMutationError(e, "EntInstallSkills")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "EntInstallSkills", "error", err)
		return nil, err
	}
	return result, nil
}

// EntUninstallSkills uninstalls skills for the enterprise with retry support.
func (s *SkillService) entUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo, provider, platform, subAgentProvider string) (*model.EntUninstallSkillsResult, error) {
	var result *model.EntUninstallSkillsResult
	err := s.retryer.Do(ctx, func() error {
		var e error
		if subAgentProvider != "" {
			scoped, ok := s.container.SkillRouter().(interface {
				EntUninstallSkillsScopedWithSubAgentProvider(context.Context, string, []model.UninstallSkillInfo, string, string, string) (*model.EntUninstallSkillsResult, error)
			})
			if !ok {
				e = model.NewBusinessError("UNSUPPORTED", "not_started")
			} else {
				result, e = scoped.EntUninstallSkillsScopedWithSubAgentProvider(ctx, identityId, skillInfos, provider, platform, subAgentProvider)
			}
		} else if scoped, ok := s.container.SkillRouter().(interface {
			EntUninstallSkillsScoped(context.Context, string, []model.UninstallSkillInfo, string, string) (*model.EntUninstallSkillsResult, error)
		}); ok {
			result, e = scoped.EntUninstallSkillsScoped(ctx, identityId, skillInfos, provider, platform)
		} else if provider != "" || platform != "" {
			e = fmt.Errorf("UNSUPPORTED")
		} else {
			result, e = s.container.SkillRouter().EntUninstallSkills(ctx, identityId, skillInfos)
		}
		if e != nil {
			return s.classifySkillMutationError(e, "EntUninstallSkills")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "EntUninstallSkills", "error", err)
		return nil, err
	}
	return result, nil
}

// Close releases resources used by the SkillService.
func (s *SkillService) Close() error {
	if s.taskPoller != nil {
		s.taskPoller.Stop()
	}
	return nil
}

func (s *SkillService) EntInstallSkillsAndWait(ctx context.Context, identityId string, skillIDs []string) ([]*model.OperationTask, error) {
	return s.EntInstallSkillsScopedAndWait(ctx, identityId, skillIDs, "", "")
}

func (s *SkillService) EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error) {
	return s.entInstallSkills(ctx, identityId, skillIDs, "", "", "")
}

func (s *SkillService) EntUninstallSkillsAndWait(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) ([]*model.OperationTask, error) {
	return s.EntUninstallSkillsScopedAndWait(ctx, identityId, skillInfos, "", "")
}

func (s *SkillService) EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error) {
	return s.entUninstallSkills(ctx, identityId, skillInfos, "", "", "")
}

// Only entered after an original mutation returned nonempty task IDs. A read or
// caller-wait failure cannot reclassify that mutation as not_started/rejected.
func (s *SkillService) waitAcceptedTasks(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error) {
	original := append([]string(nil), taskIDs...)
	results, err := s.taskPoller.WatchTasks(ctx, original, 60*time.Second)
	if err != nil {
		return results, model.NewOperationTaskWaitError(original, err)
	}
	return results, nil
}

// Only malformed post-dispatch skill task groups need this narrow preservation.
// Global input/auth/API classification and the existing retry policy stay intact.
func (s *SkillService) classifySkillMutationError(err error, operation string) error {
	var business *model.BusinessError
	if errors.As(err, &business) && business.Code == "PROTOCOL_ERROR" && business.Outcome == "unknown" {
		return err
	}
	return s.errorHandler.Classify(err, operation)
}
