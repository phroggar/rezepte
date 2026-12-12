package ai

import "time"

// Failure is a model's last failed task, as the owner's card shows it.
type Failure struct {
	Reason string    `json:"reason" enum:"unreachable,refused,timeout,empty,no-recipe-in-text,cut,too-long,internal" doc:"The reason the member saw, as a scan job's reason"`
	Status int       `json:"status,omitempty" doc:"The provider's HTTP status, absent when none answered with one"`
	At     time.Time `json:"at"`
}

// noteFailure remembers a task on m that ended with reason, until a restart
// or the owner saves or removes a model; unlike Refused, it never expires.
func (c *Client) noteFailure(m Model, reason string, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.failures[m.key()] = Failure{Reason: reason, Status: providerStatus(err), At: time.Now().UTC()}
}

// lastFailure is m's last failure, nil without one.
func (c *Client) lastFailure(m Model) *Failure {
	c.mu.Lock()
	defer c.mu.Unlock()
	if f, ok := c.failures[m.key()]; ok {
		return &f
	}
	return nil
}
